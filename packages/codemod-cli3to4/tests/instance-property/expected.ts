import SentryCli from "sentry";
import { createSentrySDK } from "sentry";

class Releaser {
  private cli: any;

  constructor() {
    this.cli = SentryCli();
  }

  async run(version: string) {
    await this.cli.release.create({ orgVersion: version });
    await this.cli.release.finalize({ orgVersion: version });
  }
}

class Field {
  private readonly cli = SentryCli();
  #sdk = createSentrySDK();

  async run(version: string) {
    await this.cli.release.create({ orgVersion: version });
    await this.#sdk["debug-files"].proguard.upload({ path: ["a"] });
  }
}

class Shared {
  static cli = SentryCli();

  async run(version: string) {
    await Shared.cli.release.create({ orgVersion: version });
  }
}

class Unrelated {
  constructor(private cli: any) {}

  async run(version: string) {
    await this.cli.releases.new(version);
  }
}

const ctx: any = {};
ctx.cli = SentryCli();
ctx.cli.release.create({ orgVersion: "1.0.0" });

let sdk: any;
sdk = createSentrySDK();
sdk["debug-files"].proguard.upload({ path: ["a"] });
