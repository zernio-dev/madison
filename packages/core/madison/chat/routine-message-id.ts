import { createHash } from 'node:crypto';
import { newDatabaseId } from '../../api/database-id';
import type { ChatRoutine } from './contract';

/** The id of a run's message. A one-off has one id for every try: the agent does not take a message twice, also when its first answer was lost. */
export const routineMessageId = ({ id, schedule }: Pick<ChatRoutine, 'id' | 'schedule'>): string =>
  schedule && 'at' in schedule ? createHash('sha256').update(`${id} ${schedule.at}`).digest('hex').slice(0, 24) : newDatabaseId();
