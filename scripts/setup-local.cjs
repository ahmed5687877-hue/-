const fs = require('fs'),
  crypto = require('crypto');
if (fs.existsSync('.env')) {
  console.log('.env already exists; left unchanged.');
  process.exit(0);
}
const template = fs
  .readFileSync('.env.example', 'utf8')
  .replace('REPLACE_WITH_64_HEX_CHARACTERS', crypto.randomBytes(32).toString('hex'));
fs.writeFileSync(
  '.env',
  template + '\nPOSTGRES_PASSWORD=' + crypto.randomBytes(24).toString('hex') + '\n',
  { flag: 'wx', mode: 0o600 },
);
console.log('Created local .env with fresh random secrets; secrets were not printed.');
