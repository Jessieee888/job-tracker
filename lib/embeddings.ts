import { GoogleGenAI } from "@google/genai";

const EMBEDDING_MODEL = "gemini-embedding-001";
const EMBEDDING_DIMENSIONS = 768;

export type EmbeddingTask = "RETRIEVAL_QUERY" | "RETRIEVAL_DOCUMENT";

export function stripContactInfo(text: string): string {
  return (
    text
      .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, " ")
      .replace(/(?:https?:\/\/|www\.)\S+/gi, " ")
      .replace(/\+?\d[\d\s().-]{7,}\d/g, (match) =>
        match.replace(/\D/g, "").length >= 9 ? " " : match,
      )
      .replace(/[ \t]{2,}/g, " ")
      .trim()
  );
}

export async function embedTexts(
  texts: string[],
  task: EmbeddingTask,
): Promise<number[][]> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not set");
  }
  if (texts.length === 0) {
    return [];
  }

  const ai = new GoogleGenAI({ apiKey });
  const response = await ai.models.embedContent({
    model: EMBEDDING_MODEL,
    contents: texts,
    config: { taskType: task, outputDimensionality: EMBEDDING_DIMENSIONS },
  });

  const vectors = (response.embeddings ?? []).map((e) => e.values ?? []);
  if (
    vectors.length !== texts.length ||
    vectors.some((v) => v.length !== EMBEDDING_DIMENSIONS)
  ) {
    throw new Error("Unexpected embedding response shape");
  }
  return vectors;
}