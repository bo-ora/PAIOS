/** A page that the search tool found, as the tool gave it. */
export interface FoundPage {
  title: string;
  url: string;
}

export interface WebFindings {
  /** What the pages say on the question. Untrusted: it repeats strangers. */
  text: string;
  /** Read from the result of the search itself, never from a model's text. */
  pages: FoundPage[];
}

/**
 * Searches the public web (ADR-0009 §8). Whatever is given leaves this machine.
 * Rejects with a `ModelError` or `ConnectorError`, whose words are fixed.
 */
export interface WebSearchProvider {
  search(question: string): Promise<WebFindings>;
}
