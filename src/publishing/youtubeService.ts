import path from 'node:path';
import fs from 'fs-extra';
import { google } from 'googleapis';
import type { ScenePlan, VideoMetadata } from '../../schemas/contracts.js';
import { PipelinePhase, type TaskNode } from '../orchestrator/types.js';
import { config } from '../utils/config.js';
import { logger } from '../utils/logger.js';
import { loadChannelProfile } from '../channel/profile.js';
import { sanitizeDescription } from './description.js';

export interface YouTubeUploadOptions {
  publish?: boolean;
  categoryId?: string;
  hasSilentFallback?: boolean;
}

export interface YouTubeUploadResult {
  status: 'uploaded' | 'skipped';
  videoId?: string;
  url?: string;
  reason?: string;
}

/**
 * Uploads a rendered MP4 as a Private draft to YouTube via OAuth2 and sets its
 * custom thumbnail. Defaults to dry-run (`publish: false`) unless explicitly
 * enabled, and refuses to upload if audio used `silent-fallback`.
 */
export async function uploadToYouTube(
  videoPath: string,
  thumbnailPath: string,
  metadata: VideoMetadata,
  options: YouTubeUploadOptions = {},
): Promise<YouTubeUploadResult> {
  const publish = options.publish ?? false;
  const categoryId = options.categoryId ?? '27'; // Education default

  if (!publish) {
    logger.info(
      { videoPath, title: metadata.titles[0] },
      'Dry-run mode: skipping YouTube upload (pass --publish to upload as Private draft).',
    );
    return {
      status: 'skipped',
      reason: 'Dry-run mode (--publish not enabled)',
    };
  }

  if (options.hasSilentFallback) {
    throw new Error(
      'Refusing to upload video to YouTube because one or more scenes used silent-fallback audio.',
    );
  }

  const clientId = config.YOUTUBE_CLIENT_ID;
  const clientSecret = config.YOUTUBE_CLIENT_SECRET;
  const refreshToken = config.YOUTUBE_REFRESH_TOKEN;

  if (!clientId || !clientSecret || !refreshToken) {
    logger.warn(
      'YouTube OAuth2 credentials (YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, YOUTUBE_REFRESH_TOKEN) are not set. Skipping YouTube upload.',
    );
    return {
      status: 'skipped',
      reason: 'Missing YouTube OAuth2 credentials in .env',
    };
  }

  if (!(await fs.pathExists(videoPath))) {
    throw new Error(`Video file not found at ${videoPath}.`);
  }
  if (!(await fs.pathExists(thumbnailPath))) {
    throw new Error(`Thumbnail file not found at ${thumbnailPath}.`);
  }

  const oauth2Client = new google.auth.OAuth2(clientId, clientSecret);
  oauth2Client.setCredentials({ refresh_token: refreshToken });

  const youtube = google.youtube({
    version: 'v3',
    auth: oauth2Client,
  });

  const profile = loadChannelProfile();
  const title = metadata.titles[0] ?? 'Untitled Video';
  logger.info(
    { title, videoPath, categoryId, privacyStatus: 'private' },
    'Uploading video as Private draft to YouTube...',
  );

  const uploadRes = await youtube.videos.insert({
    part: ['snippet', 'status'],
    requestBody: {
      snippet: {
        title,
        // Strip spoiler FAQ blocks, "synthetic voice" boilerplate and India geo hashtags.
        description: sanitizeDescription(metadata.description, profile),
        tags: metadata.tags.filter((tag) => !/^#?india$/i.test(tag.trim())),
        categoryId: options.categoryId ?? profile.category_id,
        defaultLanguage: profile.language,
        defaultAudioLanguage: profile.language,
      },
      status: {
        privacyStatus: 'private',
      },
    },
    media: {
      body: fs.createReadStream(videoPath),
    },
  });

  const uploadedId = uploadRes.data.id;
  if (!uploadedId) {
    throw new Error('YouTube upload succeeded without returning a video ID.');
  }

  logger.info({ uploadedId, thumbnailPath }, 'Setting custom YouTube thumbnail...');
  await youtube.thumbnails.set({
    videoId: uploadedId,
    media: {
      body: fs.createReadStream(thumbnailPath),
    },
  });

  const url = `https://www.youtube.com/watch?v=${uploadedId}`;
  logger.info({ uploadedId, url }, 'YouTube Private draft + thumbnail uploaded.');

  return {
    status: 'uploaded',
    videoId: uploadedId,
    url,
  };
}

/**
 * Creates the YouTube Upload DAG TaskNode depending on 'mux-final-video'
 * and 'generate-thumbnail'. Dry-run by default unless `publish: true`.
 */
export function createYouTubeUploadTask(
  videoId: string,
  options: YouTubeUploadOptions = {},
): TaskNode {
  return {
    id: 'upload-youtube',
    phase: PipelinePhase.PUBLISHING,
    dependencies: ['mux-final-video', 'generate-thumbnail'],
    execute: async (): Promise<YouTubeUploadResult> => {
      const videoRoot = path.resolve(process.cwd(), 'data', videoId);
      const planPath = path.join(videoRoot, 'scene_plan.json');
      const videoPath = path.join(videoRoot, 'output', 'final_video_with_audio.mp4');
      const thumbnailPath = path.join(videoRoot, 'output', 'thumbnail.jpg');

      const plan = (await fs.readJson(planPath)) as ScenePlan & {
        has_silent_fallback?: boolean;
      };
      return uploadToYouTube(videoPath, thumbnailPath, plan.metadata, {
        ...options,
        hasSilentFallback: options.hasSilentFallback ?? plan.has_silent_fallback,
      });
    },
  };
}
