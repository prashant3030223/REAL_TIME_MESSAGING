export type PollVoteOption = {
  id: string;
  votes: string[];
};

export function togglePollVote<Option extends PollVoteOption>(
  options: readonly Option[],
  optionId: string,
  userId: string,
  multipleAnswers: boolean,
): Option[] | null {
  const selectedOption = options.find((option) => option.id === optionId);
  if (!selectedOption) return null;

  const isRemovingVote = selectedOption.votes.includes(userId);
  return options.map((option) => {
    if (option.id === optionId) {
      return {
        ...option,
        votes: isRemovingVote
          ? option.votes.filter((voterId) => voterId !== userId)
          : [...option.votes, userId],
      };
    }
    if (!multipleAnswers) {
      return { ...option, votes: option.votes.filter((voterId) => voterId !== userId) };
    }
    return option;
  });
}

export function restorePollVote<Option extends PollVoteOption>(
  currentOptions: readonly Option[],
  originalOptions: readonly Option[],
  userId: string,
): Option[] {
  const originallySelected = new Set(
    originalOptions.filter((option) => option.votes.includes(userId)).map((option) => option.id),
  );
  return currentOptions.map((option) => {
    const votes = option.votes.filter((voterId) => voterId !== userId);
    return originallySelected.has(option.id)
      ? { ...option, votes: [...votes, userId] }
      : { ...option, votes };
  });
}
