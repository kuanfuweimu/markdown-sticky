const pad = n => String(n).padStart(2, '0');
export const dayKey = date => [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
export const atDay = key => new Date(key + 'T00:00:00');
export function offset(key, days) {
  const date = atDay(key);
  date.setDate(date.getDate() + days);
  return dayKey(date);
}
export const monday = key => offset(key, -(atDay(key).getDay() + 6) % 7);
export const clock = date => pad(date.getHours()) + ':' + pad(date.getMinutes());
export const minute = date => date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;
export function rangeOf(key, count) {
  const first = count === 7 ? monday(key) : key;
  const days = Array.from({length:count}, (_,i) => offset(first,i));
  return { days, start: atDay(first).toISOString(), end: atDay(offset(first,count)).toISOString() };
}

// Split at local midnight. Google uses exclusive ends. / 按本地午夜切分，Google 的结束时间不包含在内。
export function segments(events, key) {
  const from = atDay(key), to = atDay(offset(key,1));
  const all = [], timed = [];
  for (const event of events) {
    if (event.start.length === 10) {
      if (event.start <= key && event.end > key) all.push(event);
      continue;
    }
    const start = new Date(event.start), end = new Date(event.end);
    if (start >= to || end <= from || !(end > start)) continue;
    const top = start <= from ? 0 : minute(start);
    const bottom = end >= to ? 1440 : minute(end);
    // Reserve a legible hit area even for very short events / 短日程也保留可点击区域
    const y = Math.min(1418, top);
    timed.push({ event, y, bottom: Math.max(y+22,bottom),
      label: (start < from ? '00:00' : clock(start)) + ' – ' + (end >= to ? '24:00' : clock(end)) });
  }
  timed.sort((a,b) => a.y-b.y || b.bottom-a.bottom);
  let group = [], until = 0, lanes = [];
  function finish() {
    for (const item of group) item.columns = lanes.length;
    group = []; lanes = [];
  }
  for (const item of timed) {
    if (item.y >= until) finish();
    const free = lanes.findIndex(end => end <= item.y);
    item.lane = free === -1 ? lanes.length : free;
    lanes[item.lane] = item.bottom;
    until = Math.max(until,item.bottom);
    group.push(item);
  }
  finish();
  return { all, timed };
}
