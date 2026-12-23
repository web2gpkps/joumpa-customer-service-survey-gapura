/** Jawaban "A. Ya/Yes, pernah mengalami Kendala" dihitung kendala; "Tidak …" bukan. */
export const isIssueYes = (answer: string | undefined): boolean => {
  const a = (answer ?? "").trim();
  if (!a || /tidak\s+mengalami|^\s*b\.|^\s*tidak\b/i.test(a)) return false;
  return /pernah mengalami|^\s*(a\.\s*)?ya\b/i.test(a);
};

/** Sheet B2C punya dua kolom pertanyaan kendala: jawaban Ya di salah satunya dihitung, selain itu isian pertama. */
export const issueAnswerOf = (answers: (string | undefined)[]): string => {
  const filled = answers.map((a) => (a ?? "").trim()).filter(Boolean);
  return filled.find(isIssueYes) ?? filled[0] ?? "";
};
