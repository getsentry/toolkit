import SentryCli from "@sentry/cli";
import { createSentrySDK } from "sentry";

class Releaser {
  private cli: any;

  constructor() {
    this.cli = new SentryCli();
  }

  async run(version: string) {
    await this.cli.releases.new(version);
    await this.cli.releases.finalize(version);
  }
}

class Field {
  private readonly cli = new SentryCli();
  #sdk = createSentrySDK();

  async run(version: string) {
    await this.cli.releases.new(version);
    await this.#sdk.proguard.upload({ path: ["a"] });
  }
}

class Shared {
  static cli = new SentryCli();

  async run(version: string) {
    await Shared.cli.releases.new(version);
  }
}

class Unrelated {
  constructor(private cli: any) {}

  async run(version: string) {
    await this.cli.releases.new(version);
  }
}

const ctx: any = {};
ctx.cli = new SentryCli();
ctx.cli.releases.new("1.0.0");

let sdk: any;
sdk = createSentrySDK();
sdk.proguard.upload({ path: ["a"] });
