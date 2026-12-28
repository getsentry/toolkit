import createSentrySDK from "sentry";
import { proguard } from "./tools";
const sdk = createSentrySDK();
const config = { proguard: true, "react-native": {} };
await proguard.upload(config.proguard);
await sdk.release.create({ orgVersion: "1.0.0" });
