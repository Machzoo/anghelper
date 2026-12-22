// 다크모드: 사용자가 고른 값이 있으면 그것을, 없으면 시스템 설정(prefers-color-scheme)을 따른다.
// 첫 화면이 깜빡이지 않도록 각 페이지 <head>에서 CSS보다 먼저 동기로 불러온다.
(function () {
  var KEY = "angTheme";
  var root = document.documentElement;
  var mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function stored() {
    try {
      var v = localStorage.getItem(KEY);
      return v === "dark" || v === "light" ? v : null;
    } catch (e) {
      return null;
    }
  }

  function effective() {
    return stored() || (mq && mq.matches ? "dark" : "light");
  }

  function apply() {
    root.setAttribute("data-theme", effective());
  }

  apply();

  if (mq) {
    var onChange = function () {
      if (!stored()) apply();
    };
    if (mq.addEventListener) mq.addEventListener("change", onChange);
    else if (mq.addListener) mq.addListener(onChange);
  }

  window.AngTheme = {
    get: effective,
    toggle: function () {
      var next = effective() === "dark" ? "light" : "dark";
      try {
        localStorage.setItem(KEY, next);
      } catch (e) {
        /* 저장이 막혀 있어도 이번 화면에서는 바뀐다 */
      }
      apply();
      return next;
    },
  };
})();
