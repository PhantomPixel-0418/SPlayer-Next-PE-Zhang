import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { defineComponent, ref } from "vue";
import type { SliderMarker } from "@/components/ui/sliderMarker";
import { useSliderMarkers } from "./useSliderMarkers";

describe("滑块吸附点状态", () => {
  it("悬停吸附点被替换后回退到当前聚焦的吸附点", () => {
    const verse: SliderMarker = { value: 25, label: "Verse 1", description: "A" };
    const chorus: SliderMarker = { value: 75, label: "Chorus", description: "B" };
    const markers = ref<SliderMarker[]>([verse, chorus]);
    let api!: ReturnType<typeof useSliderMarkers>;
    const wrapper = mount(
      defineComponent({
        setup() {
          api = useSliderMarkers({
            markers: () => markers.value,
            min: () => 0,
            max: () => 100,
            trackRef: ref<HTMLElement>(),
            anchorRef: ref<HTMLElement>(),
            tipRef: () => undefined,
            tipEnabled: () => false,
          });
          return () => null;
        },
      }),
    );

    try {
      api.setHoveredMarker(verse, 0);
      api.setFocusedMarker(chorus, 1);
      expect(api.hoveredMarker.value?.description).toBe("A");

      markers.value = [{ value: 30, label: "Intro", description: "X" }, chorus];
      expect(api.hoveredMarker.value?.description).toBe("B");
    } finally {
      wrapper.unmount();
    }
  });
});
