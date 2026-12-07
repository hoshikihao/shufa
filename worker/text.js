import { Converter } from 'opencc-js/t2cn';

export const CONVERTER_VERSION = 'opencc-js@1.4.2';
const simplify = Converter({ from: 't', to: 'cn' });
export const toSimplified = (text) => simplify(text.normalize('NFC'));
export const normalizeQuery = (text) => toSimplified(text).replace(/[^\p{L}\p{N}]/gu, '');
const eras = {
  '汉': ['汉', '漢', '兩漢', '两汉', '汉代', '漢代'], '魏晋': ['魏晋', '魏晉'],
  '宋': ['宋', '宋代', '北宋', '南宋'], '唐': ['唐', '唐代'], '明': ['明', '明代'],
  '清': ['清', '清代'], '先秦': ['先秦', '春秋', '战国', '戰國']
};
const eraLabels = new Map(Object.entries(eras).flatMap(([key, values]) => values.map((era) => [toSimplified(era), key])));
export function dynastyLabel(value) {
  const plain = toSimplified(value.trim());
  return eraLabels.get(plain) || plain;
}
export const dynastyValues = (value) => eras[dynastyLabel(value)] || [dynastyLabel(value)];

// 以码点编码两字词项，避免罕见字或标点被 FTS 分词器再次拆开。
export function searchTokens(text) {
  const chars = [...normalizeQuery(text)];
  return chars.slice(1).map((char, i) => 'u' + chars[i].codePointAt(0).toString(16) + 'x' + char.codePointAt(0).toString(16)).join(' ');
}
