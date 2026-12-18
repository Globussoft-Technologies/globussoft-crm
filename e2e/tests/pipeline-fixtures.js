// Generic pipeline names allow only letters/spaces and at most 30 characters.
// Preserve the timestamp and process discriminator when shortening the label.
let lastTimestamp = 0;

function pipelineTag(label) {
  // Distinguish calls in the same millisecond even when labels truncate alike.
  lastTimestamp = Math.max(Date.now(), lastTimestamp + 1);
  const suffix = [lastTimestamp, process.pid].map((value) => [...String(value)]
    .map((digit) => String.fromCharCode(65 + Number(digit))).join('')).join(' ');
  return `${label.slice(0, 29 - suffix.length).trim()} ${suffix}`;
}

module.exports = { pipelineTag };
