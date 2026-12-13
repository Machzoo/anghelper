(function renderSharedHeader() {
  const container = document.getElementById("siteHeader");
  if (!container) return;

  container.innerHTML = `
    <style>
      .site-header-wrap,
      .site-header-wrap *,
      .site-header-wrap *::before,
      .site-header-wrap *::after {
        box-sizing: border-box;
      }
      .site-header-wrap {
        position: sticky;
        top: 0;
        z-index: 1000;
        background: rgba(255, 255, 255, 0.96);
        backdrop-filter: blur(8px);
        border-bottom: 1.5px solid #e2e8f0;
      }
      .site-header-wrap .nav-container {
        max-width: 960px;
        margin: 0 auto;
        padding: 10px 16px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .site-header-wrap .header-brand {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 36px;
        padding: 0 13px;
        border-radius: 9px;
        border: 2.5px solid #334155;
        background: #ffffff;
        font-family: -apple-system, BlinkMacSystemFont, "Malgun Gothic", sans-serif;
        font-size: 0.9rem;
        font-weight: 800;
        line-height: 1;
        color: #0f172a;
        text-decoration: none;
        letter-spacing: 0.02em;
        white-space: nowrap;
        transition: background-color 0.15s ease, border-color 0.15s ease;
      }
      .site-header-wrap .header-brand:hover {
        background: #f8fafc;
        border-color: #0f172a;
      }
      .site-header-wrap .top-right-nav {
        position: relative;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        margin-left: auto;
      }
      .site-header-wrap .home-link-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        height: 36px;
        padding: 0 12px;
        border-radius: 9px;
        background: #eff6ff;
        color: #1d4ed8;
        font-family: -apple-system, BlinkMacSystemFont, "Malgun Gothic", sans-serif;
        font-size: 0.88rem;
        font-weight: 700;
        line-height: 1;
        text-decoration: none;
        border: 2px solid #60a5fa;
        white-space: nowrap;
      }
      .site-header-wrap .home-link-btn:hover {
        background: #dbeafe;
      }
      .site-header-wrap .menu-toggle-btn {
        width: 36px;
        height: 36px;
        padding: 0;
        border-radius: 9px;
        border: 2px solid #475569;
        background: #ffffff;
        color: #0f172a;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: background-color 0.15s ease, border-color 0.15s ease;
      }
      .site-header-wrap .menu-toggle-btn:hover,
      .site-header-wrap .menu-toggle-btn[aria-expanded="true"] {
        background: #f1f5f9;
        border-color: #0f172a;
      }
      .site-header-wrap .menu-popup {
        display: none;
        position: absolute;
        top: calc(100% + 8px);
        right: 0;
        min-width: 224px;
        background: #ffffff;
        border: 2px solid #cbd5e1;
        border-radius: 14px;
        padding: 8px;
        box-shadow: 0 12px 28px rgba(15, 23, 42, 0.14);
        z-index: 1200;
      }
      .site-header-wrap .menu-popup.open {
        display: block;
      }
      .site-header-wrap .menu-popup-header {
        padding: 6px 10px 8px;
        font-size: 0.76rem;
        font-weight: 800;
        color: #6b7280;
        border-bottom: 1px solid #f1f5f9;
        margin-bottom: 4px;
      }
      .site-header-wrap .menu-popup a {
        display: flex;
        flex-direction: column;
        padding: 9px 11px;
        border-radius: 9px;
        text-decoration: none;
        color: #1f2937;
        transition: background-color 0.12s ease;
      }
      .site-header-wrap .menu-popup a:hover {
        background: #f8fafc;
      }
      .site-header-wrap .menu-popup a.active {
        background: #eff6ff;
        color: #1d4ed8;
      }
      .site-header-wrap .menu-popup-title {
        font-size: 0.9rem;
        font-weight: 700;
      }
      .site-header-wrap .menu-popup-sub {
        font-size: 0.76rem;
        color: #6b7280;
        margin-top: 1px;
      }
      @media (max-width: 600px) {
        .site-header-wrap .nav-container {
          padding: 9px 12px;
        }
        .site-header-wrap .header-brand {
          height: 34px;
          padding: 0 11px;
          font-size: 0.84rem;
          line-height: 1;
          border-radius: 8px;
          border-width: 2px;
        }
        .site-header-wrap .home-link-btn {
          height: 34px;
          padding: 0 10px;
          font-size: 0.8rem;
          line-height: 1;
        }
        .site-header-wrap .menu-toggle-btn {
          width: 34px;
          height: 34px;
        }
      }
    </style>

    <div class="site-header-wrap">
      <header>
        <div class="nav-container">
          <a href="index.html" class="header-brand">ANG HELPER</a>

          <div class="top-right-nav" id="topRightNav">
            <a href="index.html" class="home-link-btn">메인</a>
            <button
              type="button"
              class="menu-toggle-btn"
              id="menuToggleBtn"
              aria-label="전체 메뉴 열기"
              aria-expanded="false"
              aria-controls="menuPopup"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" stroke="currentColor" stroke-width="1.2" aria-hidden="true">
                <rect x="2.5" y="2.5" width="4" height="4" rx="1" />
                <rect x="9.5" y="2.5" width="4" height="4" rx="1" />
                <rect x="2.5" y="9.5" width="4" height="4" rx="1" />
                <rect x="9.5" y="9.5" width="4" height="4" rx="1" />
              </svg>
            </button>

            <div class="menu-popup" id="menuPopup" role="menu">
              <div class="menu-popup-header">바로가기 메뉴</div>
              <a href="index.html" role="menuitem">
                <span class="menu-popup-title">메인</span>
                <span class="menu-popup-sub">홈 화면으로 이동</span>
              </a>
              <a href="calculator.html" role="menuitem">
                <span class="menu-popup-title">환율 계산기</span>
                <span class="menu-popup-sub">트래블로그 VS 달러 이중환전</span>
              </a>
              <a href="map.html" role="menuitem">
                <span class="menu-popup-title">좌표 리스트</span>
                <span class="menu-popup-sub">Bar, KTV, JTV 좌표</span>
              </a>
              <a href="partners.html" role="menuitem">
                <span class="menu-popup-title">앙필 제휴</span>
                <span class="menu-popup-sub">앙필 제휴 업체 위치 및 혜택 안내</span>
              </a>
              <!-- 비행 조회 메뉴 임시 숨김 (복구: 주석 해제)
              <a href="flight-track.html" role="menuitem">
                <span class="menu-popup-title">비행 조회</span>
                <span class="menu-popup-sub">관심 편명 비행 상태 및 항적 지도</span>
              </a>
              -->
              <a href="bus.html" role="menuitem">
                <span class="menu-popup-title">제네시스 버스</span>
                <span class="menu-popup-sub">제네시스 버스 시간표 이미지</span>
              </a>
            </div>
          </div>
        </div>
      </header>
    </div>
  `;

  const currentPage = decodeURIComponent(location.pathname.split("/").pop() || "index.html");
  container.querySelectorAll(".menu-popup a").forEach((link) => {
    link.classList.toggle("active", link.getAttribute("href") === currentPage);
  });

  const menuToggleBtn = container.querySelector("#menuToggleBtn");
  const menuPopup = container.querySelector("#menuPopup");
  const topRightNav = container.querySelector("#topRightNav");

  if (!menuToggleBtn || !menuPopup || !topRightNav) return;

  function setMenuOpen(open) {
    menuPopup.classList.toggle("open", open);
    menuToggleBtn.setAttribute("aria-expanded", String(open));
  }

  menuToggleBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setMenuOpen(!menuPopup.classList.contains("open"));
  });

  menuPopup.addEventListener("click", (e) => {
    if (e.target.closest("a")) {
      setMenuOpen(false);
    }
  });

  document.addEventListener("click", (e) => {
    if (!topRightNav.contains(e.target)) {
      setMenuOpen(false);
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      setMenuOpen(false);
    }
  });
})();