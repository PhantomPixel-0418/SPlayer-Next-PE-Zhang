import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";

import AppleSlider from "./AppleSlider.vue";

const markers = [{ value: 25, label: "Verse 1", description: "A" }];

describe("苹果风格进度条唱段刻度", () => {
  it("未聚焦时收起刻度，聚焦后展开", async () => {
    const wrapper = mount(AppleSlider, {
      props: { modelValue: 0, max: 100, markers },
    });
    const container = wrapper.get(".apple-slider-markers");

    expect(container.classes()).not.toContain("is-expanded");

    await wrapper.trigger("pointerenter");
    expect(container.classes()).toContain("is-expanded");

    await wrapper.trigger("pointerleave");
    expect(container.classes()).not.toContain("is-expanded");
  });

  it("聚焦并悬停刻度时显示唱段详情", async () => {
    const wrapper = mount(AppleSlider, {
      props: { modelValue: 0, max: 100, markers },
    });

    await wrapper.trigger("pointerenter");
    await wrapper.get(".apple-slider-marker").trigger("pointerenter");
    const tip = wrapper.get(".apple-slider-marker-tip");
    expect(tip.text()).toContain("Verse 1");
    expect(tip.text()).toContain("A");
    expect(tip.find(".apple-slider-marker-tip-label").exists()).toBe(true);
    expect(tip.find(".apple-slider-marker-tip-description").exists()).toBe(true);

    await wrapper.trigger("pointerleave");
    expect(wrapper.find(".apple-slider-marker-tip").exists()).toBe(false);
  });

  it("刻度更新后使用最新详情，移除后收起提示", async () => {
    const wrapper = mount(AppleSlider, {
      props: { modelValue: 0, max: 100, markers },
    });

    await wrapper.trigger("pointerenter");
    await wrapper.get(".apple-slider-marker").trigger("pointerenter");

    await wrapper.setProps({
      markers: [{ value: 25, label: "Verse 1", description: "Kei" }],
    });
    expect(wrapper.get(".apple-slider-marker-tip").text()).toContain("Kei");
    expect(wrapper.get(".apple-slider-marker-tip").text()).not.toContain("A");

    await wrapper.setProps({ markers: [] });
    expect(wrapper.find(".apple-slider-marker-tip").exists()).toBe(false);
  });
});
