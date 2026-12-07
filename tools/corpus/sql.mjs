// 本地批量导入使用十六进制字面量，正文中的换行和引号不会改变 SQL 结构。
export function insertSql(table, values) {
  if (!/^[a-z_]+$/.test(table)) throw new Error('表名不正确');
  const literal = (value) => {
    if (value === null) return 'NULL';
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (typeof value === 'string') return "CAST(X'" + Buffer.from(value).toString('hex') + "' AS TEXT)";
    if (value instanceof Uint8Array) return "X'" + Buffer.from(value).toString('hex') + "'";
    throw new Error('无法导入的数据类型');
  };
  return 'INSERT INTO ' + table + ' VALUES(' + values.map(literal).join(',') + ');';
}
