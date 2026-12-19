// A malformed, truncated tool call may disappear from the re-rendered chat.
// Count its tokens even when the next prompt omits it.
export function usedBudget(previous: number, prompt: number, completion: number) {
  return Math.max(previous, prompt) + completion;
}

export function actionLimit(room: number, cap: number) {
  // Leave room for one short recovery turn and the reminder, when possible.
  return Math.min(cap, 1024, room >= 1152 ? room - 640 : room);
}
