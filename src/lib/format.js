// 用 date-fns 语言包的 formatLong / localize 数据做一层很小的日期格式化。
// 日期文案确实取自该语言包，但不必引入 date-fns 的核心格式化函数：
// 那些核心函数会无条件导入它内置的 en-US 默认语言，把另一语言拖进本不该有它的入口。
//
// 支持的模式字母限于本页用得到的：y / M / d / E，以及英文的序数日 do。
// 单引号内的字面量（如中文的「年」「月」「日」）按 date-fns 规则原样输出。
function localizePart(locale, kind, index, width) {
  return locale.localize[kind](index, { width });
}

function ordinal(value, options) {
  const mod10 = value % 10;
  const mod100 = value % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${value}th`;
  if (mod10 === 1) return `${value}st`;
  if (mod10 === 2) return `${value}nd`;
  if (mod10 === 3) return `${value}rd`;
  return `${value}th`;
}

function renderToken(token, date, locale) {
  const month = date.getMonth();
  const dayOfWeek = date.getDay();
  switch (token) {
    case 'yyyy':
    case 'y':
      return String(date.getFullYear());
    case 'yy':
      return String(date.getFullYear()).slice(-2);
    case 'MMMM':
      return localizePart(locale, 'month', month, 'wide');
    case 'MMM':
      return localizePart(locale, 'month', month, 'abbreviated');
    case 'MM':
      return String(month + 1).padStart(2, '0');
    case 'M':
      return String(month + 1);
    case 'dd':
      return String(date.getDate()).padStart(2, '0');
    case 'd':
      return String(date.getDate());
    case 'do':
      return ordinal(date.getDate());
    case 'EEEE':
      return localizePart(locale, 'day', dayOfWeek, 'wide');
    case 'EEE':
    case 'EE':
    case 'E':
      return localizePart(locale, 'day', dayOfWeek, 'abbreviated');
    default:
      return token;
  }
}

function applyPattern(pattern, date, locale) {
  let out = '';
  let i = 0;
  let quoted = false;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === "'") {
      // '' 表示一个字面单引号；单个 ' 切换字面量区。
      if (pattern[i + 1] === "'") {
        out += "'";
        i += 2;
        continue;
      }
      quoted = !quoted;
      i += 1;
      continue;
    }
    if (quoted) {
      out += ch;
      i += 1;
      continue;
    }
    const match = pattern.slice(i).match(/^(yyyy|yy|y|MMMM|MMM|MM|M|dd|do|d|EEEE|EEE|EE|E)/);
    if (match) {
      out += renderToken(match[0], date, locale);
      i += match[0].length;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

export function formatDate(date, locale) {
  // long 形式能同时保留该语言的年月日顺序与月份名称。
  return applyPattern(locale.formatLong.date({ width: 'long' }), date, locale);
}

export function formatMoney(amount, pack) {
  return new Intl.NumberFormat(pack.intlLocale, {
    style: 'currency',
    currency: pack.currency,
    minimumFractionDigits: pack.decimals,
    maximumFractionDigits: pack.decimals,
  }).format(amount);
}

export function pluralCategory(count, intlLocale) {
  return new Intl.PluralRules(intlLocale).select(count);
}
