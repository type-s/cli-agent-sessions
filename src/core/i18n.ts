type TranslationArg = string | number | boolean;
type Translator = (message: string, ...args: TranslationArg[]) => string;

function formatFallback(
  message: string,
  ...args: TranslationArg[]
): string {
  return message.replace(/\{(\d+)\}/g, (match, index: string) => {
    const value = args[Number(index)];
    return value === undefined ? match : String(value);
  });
}

let translator: Translator = formatFallback;

/**
 * Injected by the extension entry point as vscode.l10n.t; self-tests and plain Node fall back to English source strings.
 */
export function setTranslator(fn: Translator): void {
  translator = fn;
}

export function t(message: string, ...args: TranslationArg[]): string {
  return translator(message, ...args);
}
