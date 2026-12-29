import type { SessionType } from "@glua/shared";
import { BaseSession } from "./base";

// Wrangler needs distinct exported classes for each container/DO binding
// These exist purely to set the branch, all logic lives in BaseSession

export class GmodPublic extends BaseSession {
  protected override branch: SessionType = "public";
}

export class GmodSixtyFour extends BaseSession {
  protected override branch: SessionType = "sixty-four";
}

export class GmodPrerelease extends BaseSession {
  protected override branch: SessionType = "prerelease";
}

export class GmodDev extends BaseSession {
  protected override branch: SessionType = "dev";
}
