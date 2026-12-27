import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "vue-i18n";
import { nextTick } from "vue";

import AppleThumb from "./AppleThumb.vue";

const playerTransition = vi.hoisted(() => ({ setPlayerExpanded: vi.fn() }));

vi.mock("@/services/playerTransition", () => playerTransition);

const i18n = createI18n({
  legacy: false,
  locale: "zh-CN",
  missingWarn: false,
  fallbackWarn: false,
  messages: { "zh-CN": { player: { collapse: "收起播放器" } } },
});

/** 挂载妙控条并提供键盘与收起文案所需的国际化上下文 */
const mountThumb = () =>
  mount(AppleThumb, {
    attachTo: document.body,
    global: { plugins: [i18n] },
  });

afterEach(() => {
  document.body.innerHTML = "";
  playerTransition.setPlayerExpanded.mockClear();
});

describe("苹果风格妙控条命中区", () => {
  it("整个 100×100 区域悬停时切换方块态并在离开时回弹", async () => {
    const wrapper = mountThumb();
    try {
      const region = wrapper.get(".apple-thumb-region");
      expect(region.classes()).toContain("app-no-drag");

      await region.trigger("mouseenter", { clientX: 25, clientY: 25 });
      expect(wrapper.get(".apple-thumb-btn").classes()).toContain("is-hover");

      await region.trigger("mouseleave");
      expect(wrapper.get(".apple-thumb-btn").classes()).not.toContain("is-hover");
    } finally {
      wrapper.unmount();
    }
  });

  it("保留按压缩放、收起点击和键盘聚焦行为", async () => {
    const wrapper = mountThumb();
    try {
      const button = wrapper.get<HTMLButtonElement>(".apple-thumb-btn");
      expect(button.attributes("type")).toBe("button");
      expect(button.attributes("aria-label")).toBe("收起播放器");

      await button.trigger("pointerdown");
      expect(button.element.style.transform).toContain("scale(0.9)");
      await button.trigger("pointerup");
      expect(button.element.style.transform).not.toContain("scale(0.9)");

      button.element.focus();
      await nextTick();
      expect(
        button.element.matches(":focus-visible") || button.element === document.activeElement,
      ).toBe(true);

      await button.trigger("click");
      expect(playerTransition.setPlayerExpanded).toHaveBeenCalledWith(false);
    } finally {
      wrapper.unmount();
    }
  });
});
