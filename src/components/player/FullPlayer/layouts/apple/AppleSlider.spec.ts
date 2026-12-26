import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";

import AppleSlider from "./AppleSlider.vue";

const markers = [{ value: 25, label: "Verse 1", description: "A" }];

afterEach(() => {
  document.body.innerHTML = "";
});

describe("苹果风格进度条唱段刻度", () => {
  it("未聚焦时收起刻度，聚焦后展开", async () => {
    const wrapper = mount(AppleSlider, {
      props: { modelValue: 0, max: 100, markers },
      attachTo: document.body,
    });
    try {
      const container = wrapper.get(".apple-slider-markers");
      expect(container.classes()).not.toContain("is-expanded");
      expect(container.attributes("aria-hidden")).toBeUndefined();

      const marker = wrapper.get<HTMLButtonElement>(".apple-slider-marker");
      expect(marker.element.tagName).toBe("BUTTON");
      expect(marker.attributes("type")).toBe("button");
      expect(marker.attributes("aria-label")).toBe("Verse 1 · A");

      marker.element.focus();
      await nextTick();
      expect(container.classes()).toContain("is-expanded");
      expect(wrapper.find(".apple-slider-marker-tip").exists()).toBe(true);

      marker.element.blur();
      await nextTick();
      expect(container.classes()).not.toContain("is-expanded");
      expect(wrapper.find(".apple-slider-marker-tip").exists()).toBe(false);
    } finally {
      wrapper.unmount();
    }
  });

  it("悬停时展开刻度并显示唱段详情", async () => {
    const wrapper = mount(AppleSlider, {
      props: { modelValue: 0, max: 100, markers },
    });

    await wrapper.trigger("pointerenter");
    expect(wrapper.get(".apple-slider-markers").classes()).toContain("is-expanded");
    await wrapper.get(".apple-slider-marker").trigger("pointerenter");
    const tip = wrapper.get(".apple-slider-marker-tip");
    expect(tip.text()).toContain("Verse 1");
    expect(tip.text()).toContain("A");
    expect(tip.find(".slider-marker-tip-label").exists()).toBe(true);
    expect(tip.find(".slider-marker-tip-description").exists()).toBe(true);

    await wrapper.trigger("pointerleave");
    expect(wrapper.find(".apple-slider-marker-tip").exists()).toBe(false);
  });

  it("刻度支持键盘激活跳转", async () => {
    const wrapper = mount(AppleSlider, {
      props: { modelValue: 0, max: 100, markers },
      attachTo: document.body,
    });
    try {
      const marker = wrapper.get<HTMLButtonElement>(".apple-slider-marker");
      marker.element.focus();
      await nextTick();
      marker.element.click();
      await nextTick();
      expect(wrapper.emitted("change")).toBeUndefined();
      expect(wrapper.emitted("markerSelect")?.[0]).toEqual([25]);
    } finally {
      wrapper.unmount();
    }
  });

  it("键盘激活时将吸附点值限制在滑块范围内", async () => {
    const wrapper = mount(AppleSlider, {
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
      const markerElements = wrapper.findAll(".apple-slider-marker");
      (markerElements[0].element as HTMLButtonElement).click();
      (markerElements[1].element as HTMLButtonElement).click();
      await nextTick();
      expect(wrapper.emitted("markerSelect")).toEqual([[10], [100]]);
      expect(wrapper.emitted("change")).toBeUndefined();
    } finally {
      wrapper.unmount();
    }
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
