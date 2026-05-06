// Shared human-timing utilities.
// Every automation script must use these instead of fixed setTimeout values.

/**
 * Resolves after a random delay between min and max milliseconds.
 * Never use the same value twice — always pass a range.
 */
function humanDelay(minMs, maxMs) {
  const ms = Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Delay scaled to simulate reading time for text of a given length.
 * Assumes ~200 words/min reading speed with variance.
 */
function readingDelay(text = '') {
  const words = text.trim().split(/\s+/).length;
  const wpm = 180 + Math.random() * 60; // 180–240 wpm
  const ms = Math.round((words / wpm) * 60000);
  return humanDelay(Math.max(ms - 500, 800), ms + 800);
}

/**
 * Returns a random inter-keystroke delay in ms — simulates typing speed variance.
 */
function keystrokeDelay() {
  // Occasionally add a longer pause (simulates hesitation)
  if (Math.random() < 0.08) return 400 + Math.random() * 800;
  return 80 + Math.random() * 140;
}

/**
 * Delay between completing one form field and moving to the next.
 */
function fieldTransitionDelay() {
  return humanDelay(600, 2000);
}

/**
 * Delay between finishing evaluation of one job and moving to the next listing.
 */
function jobTransitionDelay() {
  return humanDelay(3000, 8000);
}

/**
 * Pre-click hover delay — pause before mousedown after landing on an element.
 */
function preClickDelay() {
  return humanDelay(300, 800);
}

module.exports = {
  humanDelay,
  readingDelay,
  keystrokeDelay,
  fieldTransitionDelay,
  jobTransitionDelay,
  preClickDelay,
};
