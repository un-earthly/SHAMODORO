function getShameTone(failStreak) {
  if (failStreak <= 2) return 'mild';
  if (failStreak <= 4) return 'sarcastic';
  if (failStreak <= 6) return 'roast';
  return 'apocalyptic';
}

function getWinTone(winStreak) {
  if (winStreak === 1) return 'quiet';
  if (winStreak <= 3) return 'warm';
  if (winStreak <= 5) return 'impressed';
  return 'legendary';
}

function shouldMention(failStreak) {
  return failStreak >= 7;
}

function isPublic(failStreak) {
  return failStreak >= 5;
}

module.exports = { getShameTone, getWinTone, shouldMention, isPublic };
