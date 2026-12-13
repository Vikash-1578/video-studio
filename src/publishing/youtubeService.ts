import path from 'node:path';
import fs from 'fs-extra';
import { google } from 'googleapis';
import type { ScenePlan, VideoMetadata } from '../../schemas/contracts.js';
import { PipelinePhase, type TaskNode } from '../orchestrator/types.js';
import { config } from '../utils/config.js';
import { logger } from '../utils/logger.js';
import { loadChannelProfile } from '../channel/profile.js';
import { sanitizeDescription } from './description.js';

export interface YouTubeUploadResult {
  status: 'uploaded' | 'skipped';
  videoId?: string;
  url?: string;
  reason?: string;
}

/**
 * Uploads a rendered MP4 as a Private draft to YouTube via OAuth2 and sets its
 * custom thumbnail. Gracefully skips when OAuth2 credentials are not configured.
 */
export async function uploadToYouTube(
  videoPath: string,
  thumbnailPath: string,
  metadata: VideoMetadata,
): Promise<YouTubeUploadResult> {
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
  logger.info({ title, videoPath }, 'Uploading video as Private draft to YouTube...');

  const uploadRes = await youtube.videos.insert({
    part: ['snippet', 'status'],
    requestBody: {
      snippet: {
        title,
        // Strip spoiler FAQ blocks, "synthetic voice" boilerplate and India geo hashtags.
        description: sanitizeDescription(metadata.description, profile),
        tags: metadata.tags.filter((tag) => !/^#?india$/i.test(tag.trim())),
        categoryId: profile.category_id,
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
 * Creates the optional YouTube Upload DAG TaskNode depending on 'mux-final-video'
 * and 'generate-thumbnail'.
 */
export function createYouTubeUploadTask(videoId: string): TaskNode {
  return {
    id: 'upload-youtube',
    phase: PipelinePhase.PUBLISHING,
    dependencies: ['mux-final-video', 'generate-thumbnail'],
    execute: async (): Promise<YouTubeUploadResult> => {
      const videoRoot = path.resolve(process.cwd(), 'data', videoId);
      const planPath = path.join(videoRoot, 'scene_plan.json');
      const videoPath = path.join(videoRoot, 'output', 'final_video_with_audio.mp4');
      const thumbnailPath = path.join(videoRoot, 'output', 'thumbnail.jpg');

      const plan = (await fs.readJson(planPath)) as ScenePlan;
      return uploadToYouTube(videoPath, thumbnailPath, plan.metadata);
    },
  };
}
