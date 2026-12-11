import rawQuestions from '../data/questions.json';

// The customer-facing question bank. It is the only data the visitor page
// loads: prompts, options, answers and feedback copy.
export const QUESTIONS = rawQuestions.questions;
export const DEFAULT_ROUND_MS = rawQuestions.roundDefaultMs || 45000;

export const QUESTION_BY_ID = new Map(QUESTIONS.map((q) => [q.id, q]));

export function optionLabel(question, optionId) {
  const option = question.options.find((entry) => entry.id === optionId);
  return option ? option.label : optionId;
}

export function feedbackText(question, correct) {
  const template = correct ? question.feedback.correct : question.feedback.wrong;
  return template.replaceAll('{answer}', optionLabel(question, question.answer));
}
