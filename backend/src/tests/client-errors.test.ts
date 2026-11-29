/**
 * The 4xx answers Express and body-parser raise themselves must come out as 4xx, never as the 500 catch-all (which also logs at error level and
 * sends the request to Sentry).
 *
 * Found by the chaos-engine GMS fuzzer (chaos-engine/gms-fuzz.mjs): 358 of 363 findings in one run were one of two things, on the REAL app:
 *   - `DELETE /departments/%` (a malformed percent-escape in any path parameter): 500 "Internal Error: Failed to decode param '%'";
 *   - ANY mutating request with a malformed JSON body ("Unexpected end of JSON input"): 500.
 * The real app, driven over HTTP.
 */
import request from 'supertest';
import app from '../app';
import { clientHttpError } from '../shared/middleware/errorHandler';

describe('malformed path parameter', () => {
  it.each(['%', '%E0%A4%A', '%zz'])('GET /api/v1/offices/%s is 400 INVALID_INPUT, not 500', async (bad) => {
    const res = await request(app).get(`/api/v1/offices/${bad}`);
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('INVALID_INPUT');
    expect(JSON.stringify(res.body)).not.toMatch(/URIError|decode param|stack/i);
  });
});

describe('malformed request body', () => {
  it('invalid JSON on a public POST is 400 INVALID_JSON and leaks nothing', async () => {
    const res = await request(app).post('/api/v1/auth/login').set('content-type', 'application/json').send('{"email":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
    expect(JSON.stringify(res.body)).not.toMatch(/Unexpected end|SyntaxError|stack/i);
  });

  it('an unsupported content-encoding is 415', async () => {
    const res = await request(app).post('/api/v1/auth/login').set('content-type', 'application/json').set('content-encoding', 'x-not-a-real-encoding').send('{}');
    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('a body that claims a compression it does not have is 400, not 500', async () => {
    const res = await request(app).post('/api/v1/auth/login').set('content-type', 'application/json').set('content-encoding', 'gzip').send('{}');
    expect(res.status).toBe(400);
  });

  it('a body over the limit is 413 PAYLOAD_TOO_LARGE', async () => {
    const res = await request(app).post('/api/v1/auth/login').set('content-type', 'application/json').send(JSON.stringify({ email: 'x'.repeat(11 * 1024 * 1024) }));
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('valid JSON that fails validation is still the existing 400 INVALID_INPUT with details', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_INPUT');
  });
});

describe('clientHttpError', () => {
  it('passes only exposed 4xx errors (and the param URIError) with fixed text', () => {
    expect(clientHttpError(null)).toBeNull();
    expect(clientHttpError(new Error('boom'))).toBeNull();
    expect(clientHttpError({ status: 401, response: { status: 401 } })).toBeNull(); // an upstream service's error, no `expose`
    expect(clientHttpError({ status: 500, expose: true })).toBeNull();
    const uri: any = new URIError("Failed to decode param '%'");
    uri.status = 400;
    expect(clientHttpError(uri)?.status).toBe(400);
    expect(clientHttpError({ status: 404, expose: true, message: 'C:\\secret\\path' })).toEqual({ status: 404, code: 'INVALID_INPUT', message: 'The request could not be processed.' });
    expect(clientHttpError({ status: 400, expose: true, type: 'entity.parse.failed' })?.code).toBe('INVALID_JSON');
  });
});
