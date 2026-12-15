type JsonSourceContext = {
  readonly source: string;
};

const parseJsonWithSource = JSON.parse as unknown as (
  text: string,
  reviver: (key: string, value: unknown, context: JsonSourceContext | undefined) => unknown,
) => unknown;

const LONG_INTEGER_PATTERN = /^-?(?:0|[1-9]\d*)$/;

/** 中台历史响应中的长整数未加引号时，按原始十进制文本保留，避免先转成 number 丢失精度。 */
export function parseDataPlatformJson(text: string): unknown {
  return parseJsonWithSource(text, (_key, value, context) => {
    if (typeof value !== 'number' || !context) return value;
    const { source } = context;
    if (!LONG_INTEGER_PATTERN.test(source) || source.replace('-', '').length < 16) return value;
    return source;
  });
}
