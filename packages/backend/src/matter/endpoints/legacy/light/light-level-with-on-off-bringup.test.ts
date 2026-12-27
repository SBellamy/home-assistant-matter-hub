import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type HomeAssistantEntityInformation,
  LightDeviceColorMode,
} from "@home-assistant-matter-hub/common";
import { Environment, VariableService } from "@matter/general";
import { Endpoint, VendorId } from "@matter/main";
import { ServerNode } from "@matter/main/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoggerService } from "../../../../core/app/logger.js";
import { BridgeDataProvider } from "../../../../services/bridges/bridge-data-provider.js";
import {
  type HomeAssistantAction,
  HomeAssistantActions,
} from "../../../../services/home-assistant/home-assistant-actions.js";
import type { HomeAssistantClient } from "../../../../services/home-assistant/home-assistant-client.js";
import { HomeAssistantConfig } from "../../../../services/home-assistant/home-assistant-config.js";
import { HomeAssistantEntityBehavior } from "../../../behaviors/home-assistant-entity-behavior.js";
import { AggregatorEndpoint } from "../../aggregator-endpoint.js";
import { CoverDevice } from "../cover/index.js";
import { LightDevice } from "./index.js";

let dir: string;
let env: Environment;
let calls: HomeAssistantAction[];
let counter = 0;
let server: ServerNode | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hamh-level-onoff-"));
  env = new Environment("test", Environment.default);
  env.get(VariableService).set("storage.path", dir);
  calls = [];
  env.set(HomeAssistantActions, {
    call(action: HomeAssistantAction) {
      calls.push(action);
    },
    // biome-ignore lint/suspicious/noExplicitAny: test stub
  } as any);
  env.set(
    BridgeDataProvider,
    new BridgeDataProvider({
      id: "b",
      name: "b",
      port: 0,
      filter: { include: [], exclude: [], includeMode: "any" },
      featureFlags: {},
      basicInformation: {
        vendorId: 0xfff1,
        vendorName: "t",
        productName: "t",
        productLabel: "t",
        hardwareVersion: 1,
        softwareVersion: 1,
        // biome-ignore lint/suspicious/noExplicitAny: test fixture
      } as any,
      // biome-ignore lint/suspicious/noExplicitAny: test fixture
    } as any),
  );
  env.set(HomeAssistantConfig, {
    unitSystem: { temperature: "°C" },
    // biome-ignore lint/suspicious/noExplicitAny: test stub
  } as any);
});

afterEach(async () => {
  await server?.close().catch(() => {});
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

function hsLight(entityId: string): HomeAssistantEntityInformation {
  const s = {
    entity_id: entityId,
    state: "off",
    attributes: {
      friendly_name: "Light",
      supported_color_modes: [LightDeviceColorMode.HS],
      color_mode: LightDeviceColorMode.HS,
      brightness: 26,
      hs_color: [30, 50],
    },
    context: { id: "ctx" },
    last_changed: "2026-01-01T00:00:00",
    last_updated: "2026-01-01T00:00:00",
  };
  // biome-ignore lint/suspicious/noExplicitAny: test fixture
  return { entity_id: entityId, state: s as any };
}

async function mount(
  entity: HomeAssistantEntityInformation,
  device: typeof LightDevice = LightDevice,
  mapping?: unknown,
) {
  server = await ServerNode.create({
    // biome-ignore lint/suspicious/noExplicitAny: env valid at runtime
    environment: env as any,
    id: `level-onoff-node-${counter++}`,
    network: { port: 0 },
    commissioning: { passcode: 20202021, discriminator: 3840 },
    basicInformation: { vendorId: VendorId(0xfff1), productId: 0x8000 },
  });
  const aggregator = new AggregatorEndpoint("aggregator");
  await server.add(aggregator);
  const endpoint = new Endpoint(device({ entity, mapping } as never), {
    id: "light",
  });
  await aggregator.add(endpoint);
  return endpoint;
}

// biome-ignore lint/suspicious/noExplicitAny: drive the controller command
type Agent = any;

async function act(endpoint: Endpoint, fn: (agent: Agent) => unknown) {
  await endpoint.act(async (agent) => {
    await fn(agent);
  });
}

function onOf(endpoint: Endpoint): boolean {
  // biome-ignore lint/suspicious/noExplicitAny: inspect cluster state
  return (endpoint.state as any).onOff.onOff;
}

function levelOf(endpoint: Endpoint): number {
  // biome-ignore lint/suspicious/noExplicitAny: inspect cluster state
  return (endpoint.state as any).levelControl.currentLevel;
}

const noOptions = { optionsMask: {}, optionsOverride: {} };

describe("level WithOnOff turns Matter OnOff on", () => {
  it("moveToLevelWithOnOff then colour", async () => {
    const endpoint = await mount(hsLight(`light.lw_${counter}`));
    calls.length = 0;

    await act(endpoint, (agent) =>
      agent.levelControl.moveToLevelWithOnOff({
        level: 200,
        transitionTime: null,
        ...noOptions,
      }),
    );
    expect(onOf(endpoint)).toBe(true);

    await act(endpoint, (agent) =>
      agent.colorControl.moveToHueAndSaturation({
        hue: 100,
        saturation: 200,
        transitionTime: 0,
        ...noOptions,
      }),
    );

    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      action: "light.turn_on",
      data: { brightness: 201 },
    });
    expect(calls[1]?.action).toBe("light.turn_on");
    expect(calls[1]?.data).toHaveProperty("hs_color");
  });

  it("stepWithOnOff", async () => {
    const endpoint = await mount(hsLight(`light.lw_${counter}`));
    calls.length = 0;

    await act(endpoint, (agent) =>
      agent.levelControl.stepWithOnOff({
        stepMode: 0,
        stepSize: 50,
        transitionTime: null,
        ...noOptions,
      }),
    );

    expect(onOf(endpoint)).toBe(true);
    expect(calls.map((c) => c.action)).toEqual(["light.turn_on"]);
    expect(calls[0]?.data).toHaveProperty("brightness");
  });

  it("moveToLevel without OnOff leaves it off", async () => {
    const endpoint = await mount(hsLight(`light.lw_${counter}`));

    await act(endpoint, (agent) =>
      agent.levelControl.moveToLevel({
        level: 200,
        transitionTime: null,
        ...noOptions,
      }),
    );

    expect(onOf(endpoint)).toBe(false);
  });

  it("Google room off window keeps it off", async () => {
    const endpoint = await mount(hsLight(`light.lw_${counter}`));
    await act(endpoint, (agent) => agent.onOff.on());
    calls.length = 0;

    await act(endpoint, (agent) => agent.onOff.off());
    await act(endpoint, (agent) =>
      agent.levelControl.moveToLevelWithOnOff({
        level: 15,
        transitionTime: null,
        ...noOptions,
      }),
    );

    expect(onOf(endpoint)).toBe(false);
    expect(calls.map((c) => c.action)).toEqual(["homeassistant.turn_off"]);
  });
});

// Matter 1.6.7.6: a WithOnOff command that ends at the minimum level turns the
// light off. Level 0 is raised to the minimum before it gets here.
describe("level WithOnOff at the minimum level", () => {
  const moveWithOnOff = (level: number) => (agent: Agent) =>
    agent.levelControl.moveToLevelWithOnOff({
      level,
      transitionTime: null,
      ...noOptions,
    });

  const stepWithOnOff =
    (stepMode: number, stepSize: number) => (agent: Agent) =>
      agent.levelControl.stepWithOnOff({
        stepMode,
        stepSize,
        transitionTime: null,
        ...noOptions,
      });

  async function mountOn(brightness = 128) {
    const light = hsLight(`light.min_${counter}`);
    light.state.state = "on";
    Object.assign(light.state.attributes, { brightness });
    const endpoint = await mount(light);
    calls.length = 0;
    return endpoint;
  }

  it.each([0, 1])("turns the light off on level %i", async (level) => {
    const endpoint = await mountOn();

    await act(endpoint, moveWithOnOff(level));

    expect(onOf(endpoint)).toBe(false);
    expect(calls.map((c) => c.action)).toEqual(["homeassistant.turn_off"]);
  });

  it("turns off a light that already sits at the minimum", async () => {
    const endpoint = await mountOn(1);

    await act(endpoint, moveWithOnOff(1));

    expect(onOf(endpoint)).toBe(false);
    expect(calls.map((c) => c.action)).toEqual(["homeassistant.turn_off"]);
  });

  it("does not turn on a light that is off", async () => {
    const endpoint = await mount(hsLight(`light.min_${counter}`));
    calls.length = 0;

    await act(endpoint, moveWithOnOff(1));

    expect(onOf(endpoint)).toBe(false);
    expect(calls).toEqual([]);
  });

  it("shows a light that a wall switch turns on right after that", async () => {
    const light = hsLight(`light.min_${counter}`);
    const endpoint = await mount(light);

    await act(endpoint, moveWithOnOff(1));
    await endpoint.setStateOf(HomeAssistantEntityBehavior, {
      entity: { ...light, state: { ...light.state, state: "on" } },
    });

    expect(onOf(endpoint)).toBe(true);
  });

  // Level 1 on an off light makes Apple Home turn it on at 100% (#225)
  it("keeps the level it had, as an Off does", async () => {
    const endpoint = await mountOn();

    await act(endpoint, moveWithOnOff(1));

    expect(levelOf(endpoint)).toBe(127);
  });

  it("fades out over the transition", async () => {
    const endpoint = await mountOn();

    await act(endpoint, (agent) =>
      agent.levelControl.moveToLevelWithOnOff({
        level: 0,
        transitionTime: 300,
        ...noOptions,
      }),
    );

    expect(onOf(endpoint)).toBe(false);
    expect(calls).toEqual([
      { action: "light.turn_off", data: { transition: 30 } },
    ]);
  });

  it("follows a slider that touches the minimum and goes up again", async () => {
    const endpoint = await mountOn();

    await act(endpoint, moveWithOnOff(1));
    await act(endpoint, moveWithOnOff(100));

    expect(onOf(endpoint)).toBe(true);
    expect(calls).toEqual([
      { action: "homeassistant.turn_off" },
      { action: "light.turn_on", data: { brightness: 100 } },
    ]);
  });

  // HA still reports the old brightness, the level must get through anyway
  it("goes back to the level it had before", async () => {
    const endpoint = await mountOn();

    await act(endpoint, moveWithOnOff(1));
    await act(endpoint, moveWithOnOff(127));

    expect(onOf(endpoint)).toBe(true);
    expect(calls).toEqual([
      { action: "homeassistant.turn_off" },
      { action: "light.turn_on", data: { brightness: 128 } },
    ]);
  });

  it("comes back on a step up from full brightness", async () => {
    const endpoint = await mountOn(255);

    await act(endpoint, moveWithOnOff(1));
    await act(endpoint, stepWithOnOff(0, 30));

    expect(onOf(endpoint)).toBe(true);
    expect(calls).toEqual([
      { action: "homeassistant.turn_off" },
      { action: "light.turn_on", data: { brightness: 255 } },
    ]);
  });

  // moveToLevel turns the light on in HA, Matter shows it only later
  it("turns off a light whose turn-on is still on its way", async () => {
    const endpoint = await mount(hsLight(`light.min_${counter}`));
    calls.length = 0;

    await act(endpoint, (agent) =>
      agent.levelControl.moveToLevel({
        level: 200,
        transitionTime: null,
        ...noOptions,
      }),
    );
    await act(endpoint, moveWithOnOff(1));

    expect(calls.map((c) => c.action)).toEqual([
      "light.turn_on",
      "homeassistant.turn_off",
    ]);
  });

  it("stays off when more steps down follow", async () => {
    const endpoint = await mountOn();

    for (let i = 0; i < 5; i++) {
      await act(endpoint, stepWithOnOff(1, 60));
    }

    expect(onOf(endpoint)).toBe(false);
    expect(calls).toEqual([
      { action: "light.turn_on", data: { brightness: 67 } },
      { action: "light.turn_on", data: { brightness: 7 } },
      { action: "homeassistant.turn_off" },
    ]);
  });

  it("does not turn off on a step up", async () => {
    const light = hsLight(`light.min_${counter}`);
    Object.assign(light.state.attributes, { brightness: 0 });
    const endpoint = await mount(light);
    calls.length = 0;

    await act(endpoint, stepWithOnOff(0, 1));

    expect(calls).toEqual([
      { action: "light.turn_on", data: { brightness: 1 } },
    ]);
  });

  it("dims to the minimum without OnOff", async () => {
    const endpoint = await mountOn();

    await act(endpoint, (agent) =>
      agent.levelControl.moveToLevel({
        level: 1,
        transitionTime: null,
        ...noOptions,
      }),
    );

    expect(onOf(endpoint)).toBe(true);
    expect(calls).toEqual([
      { action: "light.turn_on", data: { brightness: 1 } },
    ]);
  });

  it.each([
    ["stepWithOnOff", false, "homeassistant.turn_off"],
    ["step", true, "light.turn_on"],
  ])("%s down to the minimum leaves OnOff %s", async (command, on, action) => {
    const endpoint = await mountOn(20);

    await act(endpoint, (agent) =>
      agent.levelControl[command]({
        stepMode: 1,
        stepSize: 50,
        transitionTime: null,
        ...noOptions,
      }),
    );

    expect(onOf(endpoint)).toBe(on);
    expect(calls.map((c) => c.action)).toEqual([action]);
  });
});

describe("level WithOnOff on a cover shown as a light", () => {
  it("leaves OnOff off when the level closes the cover", async () => {
    const entityId = `cover.lw_${counter}`;
    const s = {
      entity_id: entityId,
      state: "closed",
      attributes: { friendly_name: "Cover", supported_features: 3 },
      context: { id: "ctx" },
      last_changed: "2026-01-01T00:00:00",
      last_updated: "2026-01-01T00:00:00",
    };
    const endpoint = await mount(
      // biome-ignore lint/suspicious/noExplicitAny: test fixture
      { entity_id: entityId, state: s as any },
      CoverDevice as typeof LightDevice,
      { entityId, coverExposeAsDimmableLight: true },
    );
    calls.length = 0;

    await act(endpoint, (agent) =>
      agent.levelControl.moveToLevelWithOnOff({
        level: 50,
        transitionTime: null,
        ...noOptions,
      }),
    );

    expect(onOf(endpoint)).toBe(false);
    expect(calls.map((c) => c.action)).toEqual(["cover.close_cover"]);
  });

  it.each([
    [
      "moveToLevel",
      (agent: Agent) =>
        agent.levelControl.moveToLevel({
          level: 100,
          transitionTime: 20,
          ...noOptions,
        }),
      39,
    ],
    [
      "step",
      (agent: Agent) =>
        agent.levelControl.step({
          stepMode: 1,
          stepSize: 50,
          transitionTime: 20,
          ...noOptions,
        }),
      80,
    ],
  ])("sends no transition to the cover service on %s", async (_name, command, position) => {
    const entityId = `cover.lw_${counter}`;
    const s = {
      entity_id: entityId,
      state: "open",
      attributes: {
        friendly_name: "Cover",
        supported_features: 15,
        current_position: 100,
      },
      context: { id: "ctx" },
      last_changed: "2026-01-01T00:00:00",
      last_updated: "2026-01-01T00:00:00",
    };
    const endpoint = await mount(
      // biome-ignore lint/suspicious/noExplicitAny: test fixture
      { entity_id: entityId, state: s as any },
      CoverDevice as typeof LightDevice,
      { entityId, coverExposeAsDimmableLight: true },
    );
    calls.length = 0;

    await act(endpoint, command);

    expect(calls).toEqual([
      { action: "cover.set_cover_position", data: { position } },
    ]);
  });
});

describe("level WithOnOff on a failed HA call", () => {
  it("returns OnOff to the HA state", async () => {
    const sent: string[] = [];
    const client = {
      haRunning: true,
      messageTimeoutMs: 1000,
      connection: {
        sendMessagePromise: async (message: {
          type: string;
          domain?: string;
          service?: string;
        }) => {
          if (message.type !== "call_service") return {};
          sent.push(`${message.domain}.${message.service}`);
          throw { code: "home_assistant_error", message: "failed" };
        },
      },
    } as unknown as HomeAssistantClient;
    const logger = {
      get: () => ({ info() {}, warn() {}, error() {}, debug() {} }),
    } as unknown as LoggerService;
    env.set(
      HomeAssistantActions,
      new HomeAssistantActions(logger, client, {
        retryAttempts: 1,
        retryBaseDelayMs: 1,
      }),
    );
    const endpoint = await mount(hsLight(`light.lw_${counter}`));

    await act(endpoint, (agent) =>
      agent.levelControl.moveToLevelWithOnOff({
        level: 200,
        transitionTime: null,
        ...noOptions,
      }),
    );
    expect(onOf(endpoint)).toBe(true);

    await vi.waitFor(
      () => {
        expect(sent).toContain("light.turn_on");
        expect(onOf(endpoint)).toBe(false);
      },
      { timeout: 1000, interval: 20 },
    );
  });
});
