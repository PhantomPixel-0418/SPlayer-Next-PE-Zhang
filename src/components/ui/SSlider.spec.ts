import { mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

import SSlider from "./SSlider.vue";

afterEach(() => {
  document.body.innerHTML = "";
});

/** 给水平拖拽区设置固定几何，便于按坐标断言取值 */
const mockHitboxRect = (wrapper: VueWrapper): HTMLElement => {
  const hitbox = wrapper.get(".s-slider-hitbox").element as HTMLElement;
  vi.spyOn(hitbox, "getBoundingClientRect").mockReturnValue({
    left: 100,
    top: 0,
    width: 300,
    height: 20,
    right: 400,
    bottom: 20,
    x: 100,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect);
  Object.defineProperty(hitbox, "setPointerCapture", { value: vi.fn(), configurable: true });
  return hitbox;
};

describe("滑块吸附点与水平拖拽", () => {
  it("水平模式只渲染一个拖拽区与一个拖拽点，并显示全部吸附点", () => {
    const wrapper = mount(SSlider, {
      props: {
        modelValue: 0,
        markers: [
          { value: 25, label: "Verse 1", description: "A" },
          { value: 75, label: "Chorus", description: "B" },
        ],
      },
    });

    expect(wrapper.findAll(".s-slider-hitbox")).toHaveLength(1);
    expect(wrapper.findAll(".s-slider-thumb")).toHaveLength(1);
    expect(wrapper.findAll(".s-slider-marker")).toHaveLength(2);
  });

  it("从水平拖拽区按下时按轨道坐标计算取值", async () => {
    const wrapper = mount(SSlider, { props: { modelValue: 0 } });
    mockHitboxRect(wrapper);

    await wrapper.get(".s-slider-hitbox").trigger("pointerdown", { clientX: 250, clientY: 10 });
    expect(wrapper.emitted("change")?.[0]).toEqual([50]);

    await wrapper.get(".s-slider-hitbox").trigger("pointermove", { clientX: 310, clientY: 10 });
    expect(wrapper.emitted("change")?.[1]).toEqual([70]);

    await wrapper.get(".s-slider-hitbox").trigger("pointerup");
    expect(wrapper.emitted("update:modelValue")?.[0]).toEqual([70]);
    expect(wrapper.emitted("dragEnd")?.[0]).toEqual([70]);
  });

  it("从吸附点按下时仍交给水平拖拽区处理", async () => {
    const wrapper = mount(SSlider, {
      props: {
        modelValue: 0,
        markers: [{ value: 50, label: "Chorus" }],
      },
    });
    mockHitboxRect(wrapper);

    await wrapper.get(".s-slider-marker").trigger("pointerdown", { clientX: 250, clientY: 10 });
    expect(wrapper.emitted("change")?.[0]).toEqual([50]);
  });

  it("悬停吸附点时显示唱段与演唱者详情", async () => {
    const wrapper = mount(SSlider, {
      props: {
        modelValue: 0,
        markers: [{ value: 25, label: "Verse 1", description: "A" }],
      },
    });
    const marker = wrapper.get(".s-slider-marker");

    await marker.trigger("pointerenter");
    const tip = wrapper.get(".s-slider-marker-tip");
    expect(tip.text()).toContain("Verse 1");
    expect(tip.text()).toContain("A");
    expect(tip.classes()).toContain("slider-marker-tip");
    expect(tip.find(".slider-marker-tip-label").exists()).toBe(true);
    expect(tip.find(".slider-marker-tip-description").exists()).toBe(true);

    await marker.trigger("pointerleave");
    expect(wrapper.find(".s-slider-marker-tip").exists()).toBe(false);
  });

  it("吸附点更新后使用最新详情，移除后收起提示", async () => {
    const wrapper = mount(SSlider, {
      props: {
        modelValue: 0,
        markers: [{ value: 25, label: "Verse 1", description: "A" }],
      },
    });
    await wrapper.get(".s-slider-marker").trigger("pointerenter");

    await wrapper.setProps({
      markers: [{ value: 25, label: "Verse 1", description: "Kei" }],
    });
    expect(wrapper.get(".s-slider-marker-tip").text()).toContain("Kei");
    expect(wrapper.get(".s-slider-marker-tip").text()).not.toContain("A");

    await wrapper.setProps({ markers: [] });
    expect(wrapper.find(".s-slider-marker-tip").exists()).toBe(false);
  });

  it("吸附点可聚焦并支持键盘激活", async () => {
    const wrapper = mount(SSlider, {
      props: {
        modelValue: 0,
        markers: [{ value: 25, label: "Verse 1", description: "A" }],
      },
      attachTo: document.body,
    });
    try {
      expect(wrapper.get(".s-slider-markers").attributes("aria-hidden")).toBeUndefined();
      const marker = wrapper.get<HTMLButtonElement>(".s-slider-marker");
      expect(marker.element.tagName).toBe("BUTTON");
      expect(marker.attributes("type")).toBe("button");
      expect(marker.attributes("aria-label")).toBe("Verse 1 · A");

      marker.element.focus();
      await nextTick();
      expect(wrapper.find(".s-slider-marker-tip").exists()).toBe(true);

      marker.element.click();
      await nextTick();
      expect(wrapper.emitted("change")).toBeUndefined();
      expect(wrapper.emitted("update:modelValue")?.[0]).toEqual([25]);
      expect(wrapper.emitted("markerSelect")?.[0]).toEqual([25]);
      expect(wrapper.emitted("dragEnd")).toBeUndefined();

      marker.element.blur();
      await nextTick();
      expect(wrapper.find(".s-slider-marker-tip").exists()).toBe(false);
    } finally {
      wrapper.unmount();
    }
  });

  it("键盘激活时将吸附点值限制在滑块范围内", async () => {
    const wrapper = mount(SSlider, {
      props: {
        modelValue: 0,
        min: 10,
        max: 100,
        markers: [
          { value: -50, label: "Intro" },
          { value: 200, label: "Outro" },
        ],
      },
      attachTo: document.body,
    });
    try {
      const markerElements = wrapper.findAll(".s-slider-marker");
      (markerElements[0].element as HTMLButtonElement).click();
      (markerElements[1].element as HTMLButtonElement).click();
      await nextTick();
      expect(wrapper.emitted("markerSelect")).toEqual([[10], [100]]);
      expect(wrapper.emitted("update:modelValue")).toEqual([[10], [100]]);
    } finally {
      wrapper.unmount();
    }
  });
});
