import express from 'express';
import cron from 'node-cron';
import fetch from 'node-fetch';
import { exec } from 'child_process';
import fs from 'fs';
import AWS from 'aws-sdk';

const app = express();
const PORT = process.env.PORT || 3000;
app.use(express.static('public'));

// ===== תחנות רדיו =====
const stations = [
  { name: 'Kol_Hai', stream: 'https://live.kcm.fm/live-new' },
  { name: 'Kol_Barama', stream: 'https://cdn.cybercdn.live/Kol_Barama/Live_Audio/icecast.audio' },
  { name: 'Kol_Hai_Music', stream: 'https://live.kcm.fm/livemusic' },
  { name: 'Kol_Play', stream: 'https://cdn.cybercdn.live/Kol_Barama/Music/icecast.audio' }
];

// ===== Cloudflare R2 =====
const s3 = new AWS.S3({
  endpoint: `https://${process.env.CF_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  accessKeyId: process.env.CF_ACCESS_KEY,
  secretAccessKey: process.env.CF_SECRET_KEY,
  signatureVersion: 'v4',
  region: 'auto'
});

// ===== בדיקת שבת – ירושלים =====
async function isShabbatNow() {
  const today = new Date().toISOString().split('T')[0];
  const url = `https://www.hebcal.com/hebcal?v=1&cfg=json&geonameid=281184&start=${today}&end=${today}`;
  const res = await fetch(url);
  const data = await res.json();

  let start = null;
  let end = null;

  data.items.forEach(item => {
    if (item.category === 'candles') start = new Date(item.date);
    if (item.category === 'havdalah') end = new Date(item.date);
  });

  if (!start || !end) return false;

  const now = new Date();
  return now >= start && now <= end;
}

// ===== הקלטה כל שעה =====
cron.schedule('0 * * * *', async () => {
  if (await isShabbatNow()) {
    console.log('שבת – אין הקלטות');
    return;
  }

  if (!fs.existsSync('tmp')) fs.mkdirSync('tmp');

  const ts = new Date().toISOString().replace(/:/g, '-').slice(0, 16);

  for (const station of stations) {
    const localFile = `tmp/${station.name}_${ts}.mp3`;
    const cmd = `ffmpeg -y -i ${station.stream} -t 3600 -ab 320k ${localFile}`;

    exec(cmd, async err => {
      if (err) {
        console.error(err);
        return;
      }

      const fileBuffer = fs.readFileSync(localFile);

      await s3.putObject({
        Bucket: process.env.CF_BUCKET,
        Key: localFile.replace('tmp/', ''),
        Body: fileBuffer,
        ContentType: 'audio/mpeg'
      }).promise();

      fs.unlinkSync(localFile);
      console.log('Uploaded:', localFile);
    });
  }
});

// ===== API לרשימת הקלטות =====
app.get('/api/recordings', async (req, res) => {
  const data = await s3.listObjectsV2({
    Bucket: process.env.CF_BUCKET
  }).promise();

  res.json(data.Contents || []);
});

app.listen(PORT, () => {
  console.log('Server running on port', PORT);
});
