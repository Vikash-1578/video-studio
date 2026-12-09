import { analyzeTopic } from './analyzer';

void analyzeTopic('AI tools')
  .then((idea) => {
    console.log(idea);
  })
  .catch((error: unknown) => {
    console.error('Failed to run the topic analyzer:', error);
    process.exitCode = 1;
  });
