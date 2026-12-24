import { computed } from "vue";
import { storeToRefs } from "pinia";
import { useStatusStore } from "@/stores/status";
import { useMediaStore } from "@/stores/media";
import { useSettingsStore } from "@/stores/settings";
import { buildSongSections } from "@/utils/lyric/songSections";
import type { SliderMarker } from "@/components/ui/sliderMarker";

/**
 * 生成播放条上的唱段刻度，并统一处理隐藏开关与时长校验
 * @returns 唱段刻度列表
 */
export const useSongMarkers = () => {
  const status = useStatusStore();
  const media = useMediaStore();
  const settings = useSettingsStore();
  const { duration } = storeToRefs(status);

  return computed<SliderMarker[]>(() => {
    if (settings.preset.hideSongSectionMarkers || duration.value <= 0) return [];
    return buildSongSections(media.parsedLyric).map((section) => ({
      value: section.time,
      label: section.part,
      description: section.agentName,
    }));
  });
};
