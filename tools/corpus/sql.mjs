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

// 只合并发布包生成的单行VALUES；参数语句和断点保持独立。
export function combineInserts(queries, maxBytes = 95000) {
  const output = [];
  let header, bytes = 0;
  for (const query of queries) {
    const match = !query.params && query.sql.match(/^(INSERT INTO (?:files|collections|poems|occurrences|members|aliases|poem_search)(?:\([^)]*\))? VALUES)(\(.*\));$/s);
    if (match && Buffer.byteLength(query.sql) > maxBytes) throw new Error('SQL超过安全长度，请使用参数语句');
    const added = match ? Buffer.byteLength(match[2]) + 1 : 0;
    if (match && header === match[1] && bytes + added <= maxBytes) {
      output.at(-1).sql = output.at(-1).sql.slice(0, -1) + ',' + match[2] + ';';
      bytes += added;
    } else {
      output.push({ ...query });
      header = match?.[1]; bytes = Buffer.byteLength(query.sql);
    }
  }
  return output;
}
