import type { TestCase } from "../lib/types.mts";
import type { FixturesServerHandle } from "../lib/fixtures-server.mts";

import { testCase as case01 } from "./01-static-page.mts";
import { testCase as case02 } from "./02-link-heavy-page.mts";
import { make as case03 } from "./03-form-fields.mts";
import { testCase as case04 } from "./04-search-form.mts";
import { testCase as case05 } from "./05-link-click-navigation.mts";
import { testCase as case06 } from "./06-js-evaluation.mts";

import { make as case10 } from "./10-hermetic-static.mts";
import { make as case11 } from "./11-hermetic-forms.mts";
import { make as case12 } from "./12-hermetic-keyboard.mts";
import { makeShadow as case13a, makeIframe as case13b } from "./13-hermetic-shadow.mts";
import { make as case15 } from "./14-hermetic-large-dom.mts";
import { make as case16 } from "./16-hermetic-dynamic.mts";
import { make as case17 } from "./17-hermetic-interaction-chain.mts";

import { makeObserve as case20, makeExtract as case21 } from "./20-rpc-observe-extract.mts";
import { make as case30 } from "./30-storage-cookies.mts";
import { make as case31 } from "./31-network-log.mts";

import { makeSmall as case40, makeLarge as case41 } from "./40-perf-evaluate.mts";

export interface CaseContext {
  fixtures: FixturesServerHandle;
}

export function loadCases(ctx: CaseContext): TestCase[] {
  return [
    // smoke
    case01,
    case10(ctx.fixtures),

    // extraction
    case02,
    case13a(ctx.fixtures),
    case13b(ctx.fixtures),
    case15(ctx.fixtures),
    case20(ctx.fixtures),
    case21(ctx.fixtures),

    // interaction
    case11(ctx.fixtures),
    case12(ctx.fixtures),
    case17(ctx.fixtures),
    case03(ctx.fixtures),
    case04,
    case05,

    // runtime
    case06,
    case16(ctx.fixtures),

    // network/storage
    case30(ctx.fixtures),
    case31(ctx.fixtures),

    // perf (run last; native-only, so won't slow Chrome)
    case40(ctx.fixtures),
    case41(ctx.fixtures),
  ];
}
