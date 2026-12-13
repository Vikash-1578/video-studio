import { logger } from '../utils/logger.js';
import { withRetry } from '../utils/retry.js';
import type { VideoComment, VideoEvidence } from './gapAnalysis.js';
import { fetchTranscript } from './keylessYouTube.js';
import { cached } from './researchCache.js';
import type { TopVideo } from './youtubeService.js';

/**
 * Collects what gap analysis reads about the top videos: the description (from
 * the search), the transcript (keyless captions, cached 30 days) and the top
 * comments (commentThreads.list, 1 unit per video, only with an API key).
 * Each part fails soft: a video with comments turned off just has none.
 */

export interface CommentClient {
  commentThreads: {
    list(params: {
      part: string[];
      videoId: string;
      maxResults: number;
      order: string;
      textFormat: string;
    }): Promise<{
      data: {
        items?: Array<{
          snippet?: {
            topLevelComment?: { snippet?: { textDisplay?: string | null; likeCount?: number | null } | null } | null;
          } | null;
        }> | null;
      };
    }>;
  };
}

export interface EvidenceOptions {
  transcriptVideos: number;
  commentVideos: number;
  commentsPerVideo: number;
  /** A YouTube client with commentThreads; without one, comments are skipped. */
  commentClient?: CommentClient | null;
  language?: string;
  fetchImpl?: typeof fetch;
  cache?: { dir?: string; now?: number; transcriptTtlMs: number; commentsTtlMs: number };
}

export async function fetchTopComments(
  client: CommentClient,
  videoId: string,
  max: number,
): Promise<VideoComment[]> {
  try {
    const res = await withRetry(
      () =>
        client.commentThreads.list({
          part: ['snippet'],
          videoId,
          maxResults: Math.min(100, Math.max(1, max)),
          order: 'relevance',
          textFormat: 'plainText',
        }),
      { operationName: 'youtube.commentThreads.list', maxRetries: 2 },
    );
    return (res.data.items ?? []).flatMap((item) => {
      const c = item.snippet?.topLevelComment?.snippet;
      const text = c?.textDisplay?.trim();
      return text ? [{ text, likes: c?.likeCount ?? null }] : [];
    });
  } catch (error) {
    // Comments turned off, quota spent, or a network error: carry on without them.
    logger.debug({ videoId, err: error instanceof Error ? error.message : String(error) }, 'No comments for video.');
    if (error instanceof Error && error.name === 'QuotaExceededError') throw error;
    return [];
  }
}

/** Builds gap-analysis evidence for the top videos (most viewed first). */
export async function collectVideoEvidence(videos: TopVideo[], options: EvidenceOptions): Promise<VideoEvidence[]> {
  const count = Math.max(options.transcriptVideos, options.commentVideos);
  const picked = videos.slice(0, count);

  return Promise.all(
    picked.map(async (video, index): Promise<VideoEvidence> => {
      const wantTranscript = index < options.transcriptVideos;
      const wantComments = index < options.commentVideos && Boolean(options.commentClient);

      const transcriptTask = wantTranscript
        ? options.cache
          ? cached(
              'transcript',
              `${video.videoId}:${options.language ?? 'en'}`,
              options.cache.transcriptTtlMs,
              // Throw on "no transcript" so a network blip is not cached for 30 days.
              async () => {
                const text = await fetchTranscript(video.videoId, { language: options.language, fetchImpl: options.fetchImpl });
                if (text === null) throw new Error('no transcript');
                return text;
              },
              options.cache,
            ).then((r) => r.value)
          : fetchTranscript(video.videoId, { language: options.language, fetchImpl: options.fetchImpl })
        : Promise.resolve(null);

      const commentsTask: Promise<VideoComment[]> = wantComments
        ? options.cache
          ? cached(
              'comments',
              `${video.videoId}:${options.commentsPerVideo}`,
              options.cache.commentsTtlMs,
              async () => {
                const list = await fetchTopComments(options.commentClient!, video.videoId, options.commentsPerVideo);
                if (list.length === 0) throw new Error('no comments');
                return list;
              },
              options.cache,
            )
              .then((r) => r.value)
              .catch(() => [] as VideoComment[])
          : fetchTopComments(options.commentClient!, video.videoId, options.commentsPerVideo)
        : Promise.resolve([]);

      // Comments are extra: a spent quota or closed comments just leaves them out.
      const [transcript, comments] = await Promise.all([
        transcriptTask.catch(() => null),
        commentsTask.catch((error: unknown) => {
          logger.warn({ videoId: video.videoId, err: error instanceof Error ? error.message : String(error) }, 'Skipped comments.');
          return [] as VideoComment[];
        }),
      ]);
      return {
        videoId: video.videoId,
        title: video.title,
        channelTitle: video.channelTitle ?? null,
        viewCount: video.viewCount,
        description: video.description ?? null,
        transcript,
        comments,
      };
    }),
  );
}
