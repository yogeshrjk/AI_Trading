// Call this directly in the Share tab click handler to preserve user activation.
export function requestBrowserTab(mediaDevices = navigator.mediaDevices) {
  if (typeof mediaDevices?.getDisplayMedia !== "function") {
    throw new Error("Chrome tab sharing is unavailable in this sidebar. Update Chrome and try again.");
  }
  return mediaDevices.getDisplayMedia({
    audio: false, video: { displaySurface: "browser" },
    monitorTypeSurfaces: "exclude", selfBrowserSurface: "exclude",
    surfaceSwitching: "exclude"
  });
}

export function verifyBrowserTab(stream) {
  const track = stream?.getVideoTracks()[0];
  if (!track || track.getSettings().displaySurface !== "browser") {
    stream?.getTracks().forEach((item) => item.stop());
    throw new Error("Choose Chrome Tab in the sharing window, then select your trading tab. Screen and window sharing are not used.");
  }
  return track;
}

export function captureFullTabFrame(video, canvas) {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
  const scale = Math.min(1, 1600 / video.videoWidth, 900 / video.videoHeight);
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  let min = 255, max = 0;
  for (let row = 0; row < 6; row++) {
    for (let col = 0; col < 6; col++) {
      const pixel = context.getImageData(
        Math.floor((col + .5) * canvas.width / 6),
        Math.floor((row + .5) * canvas.height / 6), 1, 1
      ).data;
      const luma = (pixel[0] + pixel[1] + pixel[2]) / 3;
      min = Math.min(min, luma);
      max = Math.max(max, luma);
    }
  }
  if (max - min < 2) return null;
  const data = canvas.toDataURL("image/jpeg", .82).split(",")[1];
  if (!data || data.length > 1_600_000) return null;
  return { data, capturedAt: Date.now() };
}
