const timeValue = document.getElementById("timeValue");

function formatTime(date) {
  return date.toLocaleTimeString([], { hour12: false });
}

function updateTime() {
  const now = new Date();
  timeValue.textContent = formatTime(now);
}

updateTime();
setInterval(updateTime, 1000);
