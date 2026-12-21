/** Verifies macOS FishJev build, Metal probe, JevChoice algorithm, and desktop JEV manager integration. */
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildWorkJev } from '../build-work-jev.mjs'
import { probeGpu } from '../../desktop/work/jev/worker.js'
import { quickDecisions } from '../../desktop/work/jev/manager.js'

if (process.platform !== 'darwin') {
  console.log('SKIP macOS FishJev')
  process.exit(0)
}

const here = dirname(fileURLToPath(import.meta.url))
const srcDir = join(here, '../Sources/WorkJev')
const dir = mkdtempSync(join(tmpdir(), 'cf-macos-jev-'))
const savedEnv = process.env.CHONKYFISH_WORK_JEV

try {
  // 1. Unit-test JevChoice.hpp directly against the v2 prompt and softmax contract.
  const unitSource = join(dir, 'test_jev_choice.mm')
  const unitBin = join(dir, 'test_jev_choice')
  writeFileSync(unitSource, `
#import <Foundation/Foundation.h>
#include <cassert>
#include <cmath>
#include <cstdio>
#include <string>
#include <vector>
#include "algorithms/JevChoice.hpp"

int main() {
    @autoreleasepool {
        NSString *cleaned = JevChoice::Clean(@"  hello   \\n\\t <|im_end|> <think>x</think>  ");
        assert([cleaned isEqual:@"hello < |im_end|> < think>x< /think>"]);

        bool threwNul = false;
        try {
            NSString *withNul = [[NSString alloc] initWithBytes:"a\\0b" length:3 encoding:NSUTF8StringEncoding];
            JevChoice::Clean(withNul);
        } catch (...) { threwNul = true; }
        assert(threwNul);

        std::string lastPrompt;
        int calls = 0;
        int n = JevChoice::Encode(@"alpha beta gamma", @"Pick one", {@"First", @"Second"}, 2048,
            [&](const std::string &prompt) {
                calls++;
                lastPrompt = prompt;
                return static_cast<int>(prompt.size() / 4);
            });
        assert(calls == 1 && n > 0);
        assert(lastPrompt.find("The same request again:") != std::string::npos);
        assert(lastPrompt.find("(A to B)") != std::string::npos);

        // Long state triggers rune-preserving truncation while keeping beginning and end.
        NSMutableString *huge = [NSMutableString stringWithString:@"START_MARK "];
        for (int i = 0; i < 400; i++) [huge appendString:@"middle_word_"];
        [huge appendString:@" END_MARK"];
        std::string truncatedPrompt;
        int truncCalls = 0;
        int tn = JevChoice::Encode(huge, @"Pick", {@"One", @"Two"}, 120,
            [&](const std::string &prompt) {
                truncCalls++;
                truncatedPrompt = prompt;
                return static_cast<int>(prompt.size() / 12);
            });
        assert(truncCalls >= 2 && tn <= 120);
        assert(truncatedPrompt.find("START_MARK") != std::string::npos);
        assert(truncatedPrompt.find("END_MARK") != std::string::npos);
        assert(truncatedPrompt.find("\\xE2\\x80\\xA6") != std::string::npos);

        // Softmax temperature calibration.
        auto probs = JevChoice::Probabilities({1.0, 3.0}, 1.0);
        assert(probs.size() == 2);
        assert(std::fabs((probs[0] + probs[1]) - 1.0) < 1e-9);
        assert(probs[1] > probs[0] && probs[1] > 0.85);

        std::puts("OK JevChoice.hpp");
    }
    return 0;
}
`)
  const compiled = spawnSync('clang++', [
    '-std=c++20', '-fobjc-arc', '-Wall', '-Werror', '-mmacosx-version-min=14.0',
    '-I', srcDir, '-framework', 'Foundation', unitSource, '-o', unitBin,
  ], { encoding: 'utf8' })
  if (compiled.status !== 0) throw new Error(compiled.stderr || compiled.stdout)
  assert.match(execFileSync(unitBin, [], { encoding: 'utf8' }), /OK JevChoice\.hpp/)

  // 2. Build FishJev into a temporary app bundle layout and test --jev-probe + worker.js + manager.js.
  const contents = join(dir, 'Test.app/Contents')
  const macos = join(contents, 'MacOS')
  const resources = join(contents, 'Resources')
  mkdirSync(macos, { recursive: true })
  mkdirSync(resources, { recursive: true })
  const tool = buildWorkJev(macos, resources, contents)
  assert.equal(lstatSync(tool).isFile(), true)
  assert.equal(existsSync(join(contents, 'Frameworks/libllama.1.dylib')), true)
  assert.equal(existsSync(join(contents, 'Frameworks/libggml-metal.1.dylib')), true)
  assert.equal(existsSync(join(resources, 'notices/llama.cpp-LICENSE.txt')), true)
  assert.equal(existsSync(join(resources, 'notices/Turion-Jev-LICENSE.txt')), true)
  assert.equal(existsSync(join(resources, 'notices/Turion-Jev-NOTICE.txt')), true)

  const rawProbe = JSON.parse(execFileSync(tool, ['--jev-probe'], { encoding: 'utf8' }))
  assert.ok('device' in rawProbe)
  assert.equal(typeof rawProbe.device, 'string')
  assert.ok(rawProbe.device.length > 0)

  process.env.CHONKYFISH_WORK_JEV = tool
  const detected = await probeGpu()
  assert.equal(detected, rawProbe.device)

  const home = join(dir, 'home')
  mkdirSync(home, { recursive: true })
  const manager = quickDecisions(home, () => true, { probe: () => Promise.resolve(detected) })
  try {
    await new Promise(resolve => setTimeout(resolve, 20))
    const status = manager.status()
    assert.equal(status.gpu, detected)
    assert.equal(status.gpuBackend, 'Metal')
    assert.equal(status.phase, 'absent')
    assert.equal(status.allowed, true)
  } finally {
    await manager.close()
  }

  console.log('PASS macOS FishJev build, Metal probe (' + detected + '), JevChoice.hpp, and quickDecisions Metal status')
} finally {
  if (savedEnv === undefined) delete process.env.CHONKYFISH_WORK_JEV
  else process.env.CHONKYFISH_WORK_JEV = savedEnv
  rmSync(dir, { recursive: true, force: true })
}
