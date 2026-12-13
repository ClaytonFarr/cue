/** Permission only. Never attach the stream to a recorder, call or transcription session. */
export async function checkMicrophone(devices: Pick<MediaDevices, 'getUserMedia'>) {
  try {
    const stream = await devices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
    return 'allowed' as const;
  } catch (error) {
    return error instanceof Error && error.name === 'NotAllowedError' ? 'denied' as const : 'missing' as const;
  }
}
