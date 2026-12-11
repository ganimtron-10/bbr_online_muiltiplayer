export function lapPosition(distance, length, laps) {
  const progress = Math.max(0, Math.min(laps, distance / length));
  const lap = Math.min(laps - 1, Math.floor(progress));
  return { lap, fraction: progress - lap };
}

export function createLineMap(element, assets, base) {
  if (!element || !assets) return;
  const markers = new Map();
  const startFlag = element.querySelector(".start-flag");
  const endFlag = element.querySelector(".end-flag");
  let lastLap = -1;

  function move(id, distance, length, laps, localLap) {
    const marker = markers.get(id);
    if (!marker) return;
    const position = lapPosition(distance, length, laps);
    const left = Math.round(position.fraction * 10000) / 100 + "%";
    if (marker.style.left !== left) marker.style.left = left;
    marker.classList.toggle("other-lap", position.lap !== localLap);
    const label = marker.alt + " · Lap " + (position.lap + 1) + "/" + laps;
    if (marker.title !== label) marker.title = label;
  }
  return {
    start(drivers) {
      element.style.setProperty("--other-lap-opacity", assets.otherLapAlpha);
      element.style.backgroundImage = 'url("' + base + assets.bar + '")';
      for (const { id, driver, local, name, color } of drivers) {
        const img = document.createElement("img");
        img.className = local ? "line-marker local-marker" : "line-marker";
        img.alt = name;
        img.title = name;
        img.src = base + (assets.portraits[driver] ?? assets.portraits.Rad);
        img.style.width = (local ? assets.localSize : assets.peerSize) / 2 + "px";
        img.style.borderColor = color;
        markers.set(id, img);
        element.append(img);
      }
      lastLap = -1;
      element.hidden = false;
    },
    update(id, distance, length, laps, remotes) {
      const { lap } = lapPosition(distance, length, laps);
      if (lastLap !== lap) {
        startFlag.src = base + (lap === 0 ? assets.flag : assets.emptyFlag);
        endFlag.src = base + (lap === laps - 1 ? assets.flag : assets.emptyFlag);
        lastLap = lap;
      }
      move(id, distance, length, laps, lap);
      for (const [peer, rival] of remotes) move(peer, rival.targetD, length, laps, lap);
    },
    remove(id) {
      markers.get(id)?.remove();
      markers.delete(id);
    },
    stop() {
      element.hidden = true;
      for (const img of markers.values()) img.remove();
      markers.clear();
    },
  };
}
