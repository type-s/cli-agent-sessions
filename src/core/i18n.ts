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
 * 由扩展入口注入 vscode.l10n.t；自检/纯 Node 环境下回退为英文源字符串。
 */
export function setTranslator(fn: Translator): void {
  translator = fn;
}

export function t(message: string, ...args: TranslationArg[]): string {
  return translator(message, ...args);
}
