import { previousScores } from './schema.ts';

export { app, archive, audit, referee, scores, live } from './schema.ts';
export const previous = previousScores('Player Name');
