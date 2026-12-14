import test from 'node:test';
import assert from 'node:assert/strict';
import { youtubeStart, youtubeVideoId } from './stem-youtube-dialog.mjs';

test('YouTube links of every usual shape give the video ID', () => {
  const id = 'dQw4w9WgXcQ';
  for (const link of [`https://www.youtube.com/watch?v=${id}`, `youtube.com/watch?v=${id}&list=PL1&index=2`, `https://m.youtube.com/watch?v=${id}`,
    `https://music.youtube.com/watch?v=${id}`, `https://youtu.be/${id}?si=abc`, `https://www.youtube.com/shorts/${id}`, `https://www.youtube.com/embed/${id}`,
    `https://www.youtube.com/live/${id}`, ` ${id} `]) assert.equal(youtubeVideoId(link), id, link);
  for (const link of ['', 'https://vimeo.com/123', 'https://www.youtube.com/', 'https://www.youtube.com/watch?v=short', 'not a url', 'https://evil.com/watch?v=dQw4w9WgXcQ'])
    assert.equal(youtubeVideoId(link), null, link);
});

test('start times read t= and start= in every YouTube format', () => {
  assert.equal(youtubeStart('https://youtu.be/dQw4w9WgXcQ?t=90'), 90);
  assert.equal(youtubeStart('https://youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s'), 90);
  assert.equal(youtubeStart('https://youtube.com/watch?v=dQw4w9WgXcQ&t=1h2m3s'), 3723);
  assert.equal(youtubeStart('https://youtube.com/embed/dQw4w9WgXcQ?start=42'), 42);
  assert.equal(youtubeStart('https://youtube.com/watch?v=dQw4w9WgXcQ'), 0);
});
