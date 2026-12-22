import { projectGoogleMessages } from "openclaw/plugin-sdk/provider-transport-runtime";

export const {
  assertGoogleRequestSize,
  captureGoogleAudioSlots,
  replaceGooglePartWithText,
  serializeGoogleRequest,
}: typeof projectGoogleMessages.requestBody = projectGoogleMessages.requestBody;
