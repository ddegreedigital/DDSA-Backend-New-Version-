const app = require('./app');
const config = require('./config');

app.listen(config.port, () => {
  // eslint-disable-next-line no-console
  console.log(`DDSA agric backend listening on :${config.port} (${config.env}, cashless=${config.cashless})`);
});
