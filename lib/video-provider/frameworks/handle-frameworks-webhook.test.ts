import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const {get,commit,syncGate,getStream,secure}=vi.hoisted(()=>({get:vi.fn(),commit:vi.fn(),syncGate:vi.fn(),getStream:vi.fn(),secure:vi.fn()}));
vi.mock('../index',()=>({getVideoProvider:()=>({assets:{get}})}));
vi.mock('./webhook-store',()=>({commitFrameworksWebhook:commit}));
vi.mock('./recording-catalog-gate',()=>({syncFrameworksRecordingCatalogGate:syncGate}));
vi.mock('./vod-policy',()=>({secureFrameworksVod:secure}));
vi.mock('@/services/streams',()=>({getStreamByStreamId:getStream}));
const {info,warn}=vi.hoisted(()=>({info:vi.fn(),warn:vi.fn()}));
vi.mock('@/lib/utils/logger',()=>({serverLogger:{info,warn,error:vi.fn(),debug:vi.fn()}}));
import {handleFrameworksWebhookEvent,type FrameworksWebhookEvent} from './handle-frameworks-webhook';
const event=(type:string,data:Record<string, unknown>={}):FrameworksWebhookEvent=>({id:'evt',type,created_at:'2026-11-23T10:00:00Z',data});
const asset={id:'hash',playbackId:'play',status:{phase:'ready'},source:{type:'recording',streamId:'parent'},videoSpec:{duration:12}};
const parentStream={creator_id:'0xowner',playback_id:'parent-play',save_recording:true as const,requires_metoken:true,metoken_price:2};
afterEach(()=>vi.unstubAllEnvs());
beforeEach(()=>{vi.stubEnv("FRAMEWORKS_NATIVE_REPLAY_ENABLED","true");vi.clearAllMocks();syncGate.mockResolvedValue(undefined);secure.mockResolvedValue(undefined);getStream.mockResolvedValue(parentStream);commit.mockResolvedValue('processed');get.mockResolvedValue(asset);});
describe('durable FrameWorks event dispatch',()=>{
 it('ignores recording callbacks with replay disabled before provider or catalog work', async () => {
  vi.stubEnv('FRAMEWORKS_NATIVE_REPLAY_ENABLED', undefined);
  expect(await handleFrameworksWebhookEvent(event('recording.ready', {artifact:{artifactHash:'hash'}}))).toBe('ignored');
  expect(get).not.toHaveBeenCalled();
  expect(syncGate).not.toHaveBeenCalled();
  expect(secure).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
 });
 it.each(['stream.live','stream.idle'])('normalizes %s parent IDs and delegates atomic persistence',async(type)=>{
  const uuid='12345678-abcd-4abc-8def-123456789abc';
  expect(await handleFrameworksWebhookEvent(event(type,{streamId:uuid}))).toBe('processed');
  expect(commit).toHaveBeenCalledWith(expect.objectContaining({streamId:Buffer.from(`Stream:${uuid}`).toString('base64'),payloadSha256:expect.stringMatching(/^[a-f0-9]{64}$/)}));expect(get).not.toHaveBeenCalled();
 });
 it('lets the durable store decide duplicates across instances',async()=>{
  commit.mockResolvedValueOnce('processed').mockResolvedValueOnce('duplicate');const input=event('stream.live',{streamId:'parent'});
  expect(await handleFrameworksWebhookEvent(input)).toBe('processed');expect(await handleFrameworksWebhookEvent(input)).toBe('duplicate');expect(commit).toHaveBeenCalledTimes(2);
 });
 it('syncs recording gate only after a processed commit',async()=>{
  await handleFrameworksWebhookEvent(event('recording.ready',{artifact:{artifactHash:'hash'}}));
  expect(commit).toHaveBeenCalledWith(expect.objectContaining({
    artifact: expect.objectContaining({ policyConfirmed: true }),
  }));
  expect(syncGate).toHaveBeenCalledWith(expect.objectContaining({assetId:'hash',playbackId:'play'}));
  expect(commit.mock.invocationCallOrder[0]).toBeLessThan(syncGate.mock.invocationCallOrder[0]);
 });
 it('does not write gate rows for opted-out recording.ready (save_recording false)',async()=>{
  getStream.mockResolvedValueOnce({...parentStream,save_recording:false});
  commit.mockResolvedValueOnce('ignored');
  expect(await handleFrameworksWebhookEvent(event('recording.ready',{artifact:{artifactHash:'hash'}}))).toBe('ignored');
  expect(secure).not.toHaveBeenCalled();
  expect(syncGate).not.toHaveBeenCalled();
  expect(commit).toHaveBeenCalledWith(expect.objectContaining({
    artifact: expect.not.objectContaining({ policyConfirmed: true }),
  }));
 });
 it('does not write gate rows when the durable transaction returns ignored',async()=>{
  commit.mockResolvedValueOnce('ignored');
  expect(await handleFrameworksWebhookEvent(event('recording.ready',{artifact:{artifactHash:'hash'}}))).toBe('ignored');
  expect(syncGate).not.toHaveBeenCalled();
 });
 it('records verified canonical recording data, excluding event-supplied owner and URLs',async()=>{
  await handleFrameworksWebhookEvent(event('recording.ready',{artifact:{artifactId:'hash'},creator:'attacker',url:'https://private.example'}));
  expect(commit).toHaveBeenCalledWith(expect.objectContaining({streamId:'parent',artifact:{assetId:'hash',playbackId:'play',durationSeconds:12,policyConfirmed:true}}));
  expect(JSON.stringify(commit.mock.calls[0])).not.toContain('attacker');
  expect(secure.mock.invocationCallOrder[0]).toBeLessThan(commit.mock.invocationCallOrder[0]);
 });
 it('does not acknowledge a recording until its exact JWT policy is confirmed',async()=>{
  secure.mockRejectedValueOnce(new Error('Policy unavailable'));await expect(handleFrameworksWebhookEvent(event('recording.ready',{artifact:{artifactHash:'hash'}}))).rejects.toThrow('Policy unavailable');expect(commit).not.toHaveBeenCalled();
  await handleFrameworksWebhookEvent(event('recording.ready',{artifact:{artifactHash:'hash'}}));expect(commit).toHaveBeenCalledOnce();
 });
 it.each(['upload.ready','clip.ready'])('stores %s readiness without inventing ownership or publishing',async(type)=>{
  get.mockResolvedValue({...asset,source:{type:'vod'}});await handleFrameworksWebhookEvent(event(type,{artifact:{artifactHash:'hash'}}));expect(commit).toHaveBeenCalled();
 });
 it('does not consume a receipt when provider lookup fails, so a retry can run',async()=>{
  get.mockResolvedValueOnce(null);const input=event('recording.ready',{artifact:{artifactId:'hash'}});
  await expect(handleFrameworksWebhookEvent(input)).rejects.toThrow(/not available/);expect(commit).not.toHaveBeenCalled();
  await handleFrameworksWebhookEvent(input);expect(commit).toHaveBeenCalledTimes(1);
 });
 it.each([undefined,{...asset,status:{phase:'processing'}},{...asset,id:'other'},{...asset,source:{type:'vod'}},{...asset,source:{type:'recording',streamId:'other'}}])('rejects unverified recording data',async(value)=>{
  get.mockResolvedValue(value);await expect(handleFrameworksWebhookEvent(event('recording.ready',{artifact:{artifactHash:'hash'},streamId:'parent'}))).rejects.toThrow();expect(commit).not.toHaveBeenCalled();
 });
 it('rejects business events without source time or required IDs',async()=>{
  await expect(handleFrameworksWebhookEvent({...event('stream.live',{streamId:'parent'}),created_at:undefined})).rejects.toThrow(/timestamp/);
  await expect(handleFrameworksWebhookEvent(event('stream.live'))).rejects.toThrow(/stream ID/);expect(commit).not.toHaveBeenCalled();
 });
 it('accepts signed test probes without provider or database work',async()=>{
  expect(await handleFrameworksWebhookEvent(event('webhook.test'))).toBe('ignored');expect(get).not.toHaveBeenCalled();expect(commit).not.toHaveBeenCalled();
 });
});

it('logs the event id together with the asset id, which the receipt table cannot express',async()=>{
 commit.mockResolvedValue('processed');
 get.mockResolvedValue({id:'asset-1',playbackId:'play-1',status:{phase:'ready'},source:{type:'upload'},videoSpec:{duration:12}});
 await handleFrameworksWebhookEvent({id:'evt-1',type:'upload.ready',created_at:new Date(0).toISOString(),
  data:{artifact:{artifactId:'asset-1'}}});
 const [,context]=warn.mock.calls.at(-1)!;
 expect(context).toMatchObject({eventId:'evt-1',eventType:'upload.ready',assetId:'asset-1',playbackId:'play-1'});
});

it('emits no success line when the write rejects',async()=>{
 commit.mockRejectedValue(new Error('database unavailable'));
 get.mockResolvedValue({id:'asset-2',playbackId:'play-2',status:{phase:'ready'},source:{type:'upload'},videoSpec:{duration:5}});
 warn.mockClear();
 await expect(handleFrameworksWebhookEvent({id:'evt-2',type:'upload.ready',created_at:new Date(0).toISOString(),
  data:{artifact:{artifactId:'asset-2'}}})).rejects.toThrow('database unavailable');
 expect(warn).not.toHaveBeenCalledWith('[frameworks webhook] event processed',expect.anything());
});

it('emits no success line for a duplicate or ignored delivery',async()=>{
 get.mockResolvedValue({id:'asset-3',playbackId:'play-3',status:{phase:'ready'},source:{type:'upload'},videoSpec:{duration:5}});
 for(const result of ['duplicate','ignored'] as const){
  commit.mockResolvedValue(result);
  warn.mockClear();
  const outcome=await handleFrameworksWebhookEvent({id:'evt-3',type:'upload.ready',created_at:new Date(0).toISOString(),
   data:{artifact:{artifactId:'asset-3'}}});
  expect(outcome).toBe(result);
  expect(warn).not.toHaveBeenCalledWith('[frameworks webhook] event processed',expect.anything());
 }
});