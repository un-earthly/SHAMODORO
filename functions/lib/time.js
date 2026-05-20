function nextCronTick(now = Date.now()) {
  return new Date(Math.ceil(now / 60000) * 60000);
}

module.exports = { nextCronTick };
