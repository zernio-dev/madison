import { z } from 'zod';
import { requestSystemOne, type ClassifierCallOptions, type ClassifierTransport } from './request-system-one';

const choiceAnswer = z.object({
  type: z.literal('choice'),
  choice: z.string(),
  confidence: z.number().min(0).max(1),
  probabilities: z.record(z.string(), z.number().min(0).max(1)),
});

export interface ClassifierChoice<Option extends string> {
  choice: Option;
  confidence: number;
  probabilities: Record<Option, number>;
}

/**
 * The classifier's pick among `options` (option id to its description) for `state`. Null
 * when the classifier has no usable answer or picks an id outside `options`; never rejects.
 */
export async function requestClassifierChoice<Option extends string>({
  instructions,
  options,
  ...call
}: ClassifierTransport &
  ClassifierCallOptions & {
    instructions: string;
    options: Record<Option, string>;
  }): Promise<ClassifierChoice<Option> | null> {
  const answers = await requestSystemOne({
    ...call,
    questions: { pick: { type: 'choice', instructions, criteria: options } },
    answerSchema: choiceAnswer,
  });
  const answer = answers?.pick;
  if (!answer || !(answer.choice in options)) return null;
  return {
    choice: answer.choice as Option,
    confidence: answer.confidence,
    probabilities: answer.probabilities as Record<Option, number>,
  };
}
