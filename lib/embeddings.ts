// Removes contact details from resume text before it is sent to an
// external embedding API. The original resume in the database is never changed.
export function stripContactInfo(text: string): string {
  return (
    text
      // Emails, e.g. jane.doe@mail.com
      .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, " ")
      // URLs (LinkedIn, GitHub, portfolio, ...)
      .replace(/(?:https?:\/\/|www\.)\S+/gi, " ")
      // Phone numbers: a run of digits and separators with at least 9 digits.
      // The digit count check avoids removing date ranges like "2022 - 2024".
      .replace(/\+?\d[\d\s().-]{7,}\d/g, (match) =>
        match.replace(/\D/g, "").length >= 9 ? " " : match,
      )
      // Collapse the extra whitespace left behind
      .replace(/[ \t]{2,}/g, " ")
      .trim()
  );
}