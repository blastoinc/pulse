import { translate } from "./i18n/catalog.ts";
import type { Language } from "./i18n/languages.ts";

export class Failure extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The Blasto rules trapped or gave an answer that the host cannot trust. Requests must be refused. */
export class RulesFailure extends Failure {
  constructor() {
    super(503, "rulesUnavailable");
  }
}

/** Refuse a request when the Blasto rules cannot answer. This path needs no rules. */
export function refuse(lang: Language = "en") {
  const { status, message } = new RulesFailure();
  return Response.json(
    { api_version: "1", error: translate(lang, message) },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}
