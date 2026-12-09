import { fetchTrends } from './trends';

void fetchTrends('AI tools')
  .then((results) => {
    console.log(results);
  })
  .catch((error: unknown) => {
    console.error('Failed to run the Google Trends test:', error);
    process.exitCode = 1;
  });
