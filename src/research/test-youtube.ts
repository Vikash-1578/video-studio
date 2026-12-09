import { fetchTopVideos } from './youtube';

void fetchTopVideos('AI tools')
  .then((videos) => {
    console.log(
      videos.slice(0, 3).map(({ title, viewCount, viewToSubRatio }) => ({
        title,
        viewCount,
        viewToSubRatio,
      })),
    );
  })
  .catch((error: unknown) => {
    console.error('Failed to run the YouTube research test:', error);
    process.exitCode = 1;
  });
