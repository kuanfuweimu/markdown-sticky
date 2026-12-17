// Shared by the desktop window background and the canvas to prevent a flash.
module.exports = function plum(tone, lift = 0) {
  const step = Math.round((100 - tone) * 1.22);
  return '#' + [32, 22, 43].map(c => (c + step + lift).toString(16).padStart(2, '0')).join('');
};
