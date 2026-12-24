import { AudioFrame, AudioSource, EncryptionType, LocalAudioTrack, Room, RoomEvent, TrackPublishOptions, TrackSource } from '@livekit/rtc-node';
import { E2eeRequest, FfiRequest, FrameCryptorSetKeyIndexRequest, KeyDerivationFunction, livekitFfiRequest } from '@livekit/rtc-ffi-bindings';
import { CHANNELS, RATE } from './player.js';

const QUEUE_MS = 400; // audio sent ahead, which also still plays after a pause
const MUSIC_BITRATE = 128000n;

/** Connects to a call's LiveKit room and publishes one encrypted audio track. */
export async function connect(call, key, onClose) {
  const room = new Room();
  await room.connect(call.livekit.url, call.livekit.token, {
    autoSubscribe: false,
    dynacast: false,
    encryption: {
      encryptionType: EncryptionType.GCM,
      // What the Ferrovyn app uses.
      keyProviderOptions: {
        sharedKey: key.key,
        ratchetSalt: new TextEncoder().encode('LKFrameEncryptionKey'),
        ratchetWindowSize: 0,
        failureTolerance: -1,
        keyRingSize: 256,
        keyDerivationFunction: KeyDerivationFunction.HKDF,
      },
    },
  });
  const source = new AudioSource(RATE, CHANNELS, QUEUE_MS);
  const track = LocalAudioTrack.createAudioTrack('music', source);
  let current = key;
  let publication;

  // Encrypts with the current key from the next frame on. rtc-node 1.2.4's own
  // FrameCryptor.setKeyIndex leaves out the track and fails, so this sends the request itself.
  function useKey() {
    room.e2eeManager.keyProvider.setSharedKey(current.key, current.id);
    const value = new E2eeRequest({
      roomHandle: room.e2eeManager.roomHandle,
      message: {
        case: 'cryptorSetKeyIndex',
        value: new FrameCryptorSetKeyIndexRequest({
          participantIdentity: room.localParticipant.identity,
          trackSid: publication.sid,
          keyIndex: current.id,
        }),
      },
    });
    livekitFfiRequest(new FfiRequest({ message: { case: 'e2ee', value } }).toBinary());
  }

  async function close() {
    room.off(RoomEvent.Disconnected, onClose);
    await room.disconnect();
    await track.close();
  }

  try {
    room.on(RoomEvent.Disconnected, onClose);
    room.e2eeManager.setEnabled(true);
    publication = await room.localParticipant.publishTrack(track, new TrackPublishOptions({
      source: TrackSource.SOURCE_MICROPHONE,
      audioEncoding: { maxBitrate: MUSIC_BITRATE },
      dtx: false,
    }));
    useKey();
    // A full reconnect publishes the track again, which starts at key 0.
    room.on(RoomEvent.Reconnected, useKey);
  } catch (err) {
    await close().catch(() => {});
    throw err;
  }

  return {
    setKey(next) {
      current = next;
      useKey();
    },
    write: (samples) => source.captureFrame(new AudioFrame(samples, RATE, CHANNELS, samples.length / CHANNELS)),
    flush: () => source.clearQueue(),
    drained: () => source.waitForPlayout(),
    close,
  };
}
