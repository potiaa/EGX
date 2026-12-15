(function (globalScope) {
  'use strict';

  function computeIndicatorsBase(candles) {
    const n = Array.isArray(candles) ? candles.length : 0;
    const atr = new Float64Array(n);
    const avgBody = new Float64Array(n);
    const avgVol = new Float64Array(n);
    const emaFast = new Float64Array(n);
    const emaSlow = new Float64Array(n);
    const trend = new Array(n);

    if (n === 0) {
      return { atr, avgBody, avgVol, emaFast, emaSlow, trend };
    }

    const atrPeriod = 14;
    const bodyPeriod = 14;
    const volPeriod = 20;
    const kFast = 2 / (8 + 1);
    const kSlow = 2 / (21 + 1);

    let bodySum = 0;
    let volSum = 0;
    let validVolCount = 0;

    for (let i = 0; i < n; i++) {
      const c = candles[i];
      const op = Number(c.open);
      const hi = Number(c.high);
      const lo = Number(c.low);
      const cl = Number(c.close);
      const vol = Math.max(0, Number(c.volume) || 0);
      const prevCl = i > 0 ? Number(candles[i - 1].close) : op;

      const tr = Math.max(
        Math.max(0, hi - lo),
        Math.abs(hi - prevCl),
        Math.abs(lo - prevCl)
      );
      if (i === 0) {
        atr[0] = tr > 0 ? tr : Math.max(0.001, cl * 0.01);
      } else {
        const effP = Math.min(atrPeriod, i + 1);
        atr[i] = ((atr[i - 1] * (effP - 1)) + tr) / effP;
      }

      const body = Math.abs(cl - op);
      bodySum += body;
      if (i >= bodyPeriod) {
        const oldC = candles[i - bodyPeriod];
        bodySum -= Math.abs(Number(oldC.close) - Number(oldC.open));
      }
      avgBody[i] = bodySum / Math.min(bodyPeriod, i + 1);

      volSum += vol;
      if (vol > 0) validVolCount++;
      if (i >= volPeriod) {
        const oldV = Math.max(0, Number(candles[i - volPeriod].volume) || 0);
        volSum -= oldV;
        if (oldV > 0) validVolCount = Math.max(0, validVolCount - 1);
      }
      avgVol[i] = validVolCount > 0 ? (volSum / Math.min(volPeriod, i + 1)) : 0;

      if (i === 0) {
        emaFast[0] = cl;
        emaSlow[0] = cl;
      } else {
        emaFast[i] = cl * kFast + emaFast[i - 1] * (1 - kFast);
        emaSlow[i] = cl * kSlow + emaSlow[i - 1] * (1 - kSlow);
      }

      const slopeWin = Math.min(4, i);
      const prevFast = i > 0 ? emaFast[i - slopeWin] : cl;
      const diff = emaFast[i] - emaSlow[i];
      const slope = emaFast[i] - prevFast;
      const flatEps = Math.max(1e-6, atr[i] * 0.12);
      if (diff > flatEps && slope >= -flatEps * 0.4) {
        trend[i] = 'up';
      } else if (diff < -flatEps && slope <= flatEps * 0.4) {
        trend[i] = 'down';
      } else if (slope > flatEps * 0.8) {
        trend[i] = 'up';
      } else if (slope < -flatEps * 0.8) {
        trend[i] = 'down';
      } else {
        trend[i] = 'flat';
      }
    }

    return { atr, avgBody, avgVol, emaFast, emaSlow, trend };
  }

  function linePriceAt(p1, p2, idx) {
    if (!p1 || !p2) return 0;
    const dx = Number(p2.index) - Number(p1.index);
    if (Math.abs(dx) < 1e-9) return Number(p1.price || 0);
    return Number(p1.price) + ((Number(p2.price) - Number(p1.price)) / dx) * (Number(idx) - Number(p1.index));
  }

  function extractAdaptiveSwings(candles, atr, sensitivity = 'balanced') {
    const n = Array.isArray(candles) ? candles.length : 0;
    if (n < 7) return [];

    const baseLen = Math.max(3, Math.min(7, Math.floor(n / 22)));
    const pivotLen = sensitivity === 'strict'
      ? Math.min(9, baseLen + 2)
      : (sensitivity === 'wide' ? Math.max(2, baseLen - 1) : baseLen);

    const minMoveMult = sensitivity === 'strict' ? 1.0 : (sensitivity === 'wide' ? 0.45 : 0.7);

    const raw = [];
    for (let i = pivotLen; i < n - pivotLen; i++) {
      const hi = Number(candles[i].high);
      const lo = Number(candles[i].low);
      let isHigh = true;
      let isLow = true;
      for (let k = i - pivotLen; k <= i + pivotLen; k++) {
        if (k === i) continue;
        const kHi = Number(candles[k].high);
        const kLo = Number(candles[k].low);
        if (k < i ? kHi > hi : kHi >= hi) isHigh = false;
        if (k < i ? kLo < lo : kLo <= lo) isLow = false;
        if (!isHigh && !isLow) break;
      }
      if (isHigh) {
        raw.push({ type: 'H', index: i, time: Number(candles[i].time), price: hi });
      }
      if (isLow) {
        raw.push({ type: 'L', index: i, time: Number(candles[i].time), price: lo });
      }
    }

    if (!raw.length) return [];

    // تنظيف الارتكازات لتصبح متبادلة صارمة H / L مع فلتر حركة دنيا معتمد على ATR
    const alternating = [];
    for (const pt of raw) {
      if (!alternating.length) {
        alternating.push(pt);
        continue;
      }
      const prev = alternating[alternating.length - 1];
      if (pt.type === prev.type) {
        if ((pt.type === 'H' && pt.price > prev.price) || (pt.type === 'L' && pt.price < prev.price)) {
          alternating[alternating.length - 1] = pt;
        }
      } else {
        const localAtr = Math.max(1e-6, atr[pt.index] || atr[prev.index] || Math.abs(pt.price) * 0.01);
        const move = Math.abs(pt.price - prev.price);
        if (move >= minMoveMult * localAtr || alternating.length < 2) {
          alternating.push(pt);
        }
      }
    }

    // ضمان عدم انتهاء التصفية بنقطتين متشابهتين في النوع
    const cleaned = [];
    for (const pt of alternating) {
      if (!cleaned.length) {
        cleaned.push(pt);
        continue;
      }
      const last = cleaned[cleaned.length - 1];
      if (pt.type === last.type) {
        if ((pt.type === 'H' && pt.price > last.price) || (pt.type === 'L' && pt.price < last.price)) {
          cleaned[cleaned.length - 1] = pt;
        }
      } else {
        cleaned.push(pt);
      }
    }

    return cleaned;
  }

  function detectPriceActionPatterns(candles, opts = {}) {
    if (!Array.isArray(candles) || candles.length < 5) return [];
    const n = candles.length;
    const sensitivity = String(opts.sensitivity || 'balanced');
    const maxPatterns = Math.max(3, Math.min(30, parseInt(opts.maxPatterns, 10) || 12));
    const sideMode = String(opts.sideMode || 'Both');
    const requireContext = opts.requireContext !== false;

    const { atr, avgBody, avgVol, trend } = computeIndicatorsBase(candles);
    const minGapBars = sensitivity === 'wide' ? 1 : 2;
    const rawCandidates = [];

    const candleMetrics = (c) => {
      const op = Number(c.open);
      const hi = Number(c.high);
      const lo = Number(c.low);
      const cl = Number(c.close);
      const vol = Math.max(0, Number(c.volume) || 0);
      const range = Math.max(1e-9, hi - lo);
      const body = Math.abs(cl - op);
      const bodyTop = Math.max(op, cl);
      const bodyBot = Math.min(op, cl);
      const upperWick = Math.max(0, hi - bodyTop);
      const lowerWick = Math.max(0, bodyBot - lo);
      return {
        op, hi, lo, cl, vol, range, body, bodyTop, bodyBot, upperWick, lowerWick,
        isBull: cl > op,
        isBear: cl < op,
        mid: (op + cl) / 2
      };
    };

    const isLocalExtreme = (idx, dir) => {
      const look = Math.min(5, idx);
      if (look < 2) return false;
      const target = candles[idx];
      if (dir === 'bull') {
        const curLow = Number(target.low);
        const prevLow = idx > 0 ? Number(candles[idx - 1].low) : curLow;
        const winLow = Math.min(curLow, prevLow);
        for (let j = idx - look; j < idx; j++) {
          if (Number(candles[j].low) < winLow * 0.999) return false;
        }
        return true;
      } else {
        const curHigh = Number(target.high);
        const prevHigh = idx > 0 ? Number(candles[idx - 1].high) : curHigh;
        const winHigh = Math.max(curHigh, prevHigh);
        for (let j = idx - look; j < idx; j++) {
          if (Number(candles[j].high) > winHigh * 1.001) return false;
        }
        return true;
      }
    };

    const hasDownContext = (idx) => {
      if (!requireContext) return true;
      const t = trend[Math.max(0, idx - 1)];
      if (t === 'down') return true;
      const back = Math.max(0, idx - 4);
      return Number(candles[idx - 1].close) < Number(candles[back].open);
    };

    const hasUpContext = (idx) => {
      if (!requireContext) return true;
      const t = trend[Math.max(0, idx - 1)];
      if (t === 'up') return true;
      const back = Math.max(0, idx - 4);
      return Number(candles[idx - 1].close) > Number(candles[back].open);
    };

    for (let i = 2; i < n; i++) {
      const c2 = candleMetrics(candles[i]);
      const c1 = candleMetrics(candles[i - 1]);
      const c0 = candleMetrics(candles[i - 2]);
      const localAtr = Math.max(1e-6, atr[i] || c2.range);
      const localAvgBody = Math.max(1e-6, avgBody[i] || c2.body || localAtr * 0.4);
      const av = avgVol[i] || 0;
      const volRatio = av > 0 ? Number((c2.vol / av).toFixed(2)) : 1.0;
      const gapTol = localAtr * 0.08;

      const picked = [];
      const pushPat = (code, nameAr, shortAr, shortEn, dir, barsCount, basePriority) => {
        if (sideMode === 'Bull' && dir !== 'bull') return;
        if (sideMode === 'Bear' && dir !== 'bear') return;

        let strength = 1;
        if (volRatio >= 1.25 || (dir !== 'neutral' && ((dir === 'bull' && hasDownContext(i)) || (dir === 'bear' && hasUpContext(i))))) {
          strength++;
        }
        if ((barsCount >= 2 || code.includes('ENGULF') || code.includes('STAR')) && dir !== 'neutral' && isLocalExtreme(i, dir)) {
          strength++;
        } else if (volRatio >= 1.6 && c2.body >= localAvgBody * 1.1) {
          strength++;
        }
        strength = Math.min(3, strength);

        if (sensitivity === 'strict' && strength < 2) return;

        picked.push({
          code,
          nameAr,
          shortAr,
          shortEn,
          dir,
          index: i,
          time: Number(candles[i].time),
          price: dir === 'bull' ? c2.lo : (dir === 'bear' ? c2.hi : c2.cl),
          high: c2.hi,
          low: c2.lo,
          strength,
          volRatio,
          barsCount,
          _prio: basePriority + strength * 2
        });
      };

      // 1. الأنماط الثلاثية
      if (hasDownContext(i - 1) && c0.isBear && c0.body >= localAvgBody * 0.75 && c1.body <= c0.body * 0.38 && c2.isBull && c2.cl >= c0.mid && c2.body >= localAvgBody * 0.5) {
        pushPat('MORNING_STAR', 'نجمة الصباح', 'نجمة ص', 'M.Star', 'bull', 3, 95);
      }
      if (hasUpContext(i - 1) && c0.isBull && c0.body >= localAvgBody * 0.75 && c1.body <= c0.body * 0.38 && c2.isBear && c2.cl <= c0.mid && c2.body >= localAvgBody * 0.5) {
        pushPat('EVENING_STAR', 'نجمة المساء', 'نجمة م', 'E.Star', 'bear', 3, 95);
      }
      if (
        c0.isBull && c1.isBull && c2.isBull &&
        c0.body >= c0.range * 0.55 && c1.body >= c1.range * 0.55 && c2.body >= c2.range * 0.55 &&
        c1.cl > c0.cl && c2.cl > c1.cl &&
        c1.op >= c0.op - gapTol && c1.op <= c0.cl + gapTol &&
        c2.op >= c1.op - gapTol && c2.op <= c1.cl + gapTol
      ) {
        pushPat('THREE_WHITE_SOLDIERS', 'الجنود الثلاثة', '3 جنود', '3W.Sol', 'bull', 3, 92);
      }
      if (
        c0.isBear && c1.isBear && c2.isBear &&
        c0.body >= c0.range * 0.55 && c1.body >= c1.range * 0.55 && c2.body >= c2.range * 0.55 &&
        c1.cl < c0.cl && c2.cl < c1.cl &&
        c1.op <= c0.op + gapTol && c1.op >= c0.cl - gapTol &&
        c2.op <= c1.op + gapTol && c2.op >= c1.cl - gapTol
      ) {
        pushPat('THREE_BLACK_CROWS', 'الغربان الثلاثة', '3 غربان', '3B.Crow', 'bear', 3, 92);
      }

      // 2. الأنماط الثنائية
      if (hasDownContext(i) && c1.isBear && c2.isBull && c2.body >= c1.body * 1.05 && c2.op <= c1.cl + gapTol && c2.cl >= c1.op - gapTol * 0.5 && c2.body >= localAvgBody * 0.65) {
        pushPat('BULLISH_ENGULFING', 'ابتلاعية شرائية', 'ابتلاع ↑', 'B.Eng', 'bull', 2, 86);
      }
      if (hasUpContext(i) && c1.isBull && c2.isBear && c2.body >= c1.body * 1.05 && c2.op >= c1.cl - gapTol && c2.cl <= c1.op + gapTol * 0.5 && c2.body >= localAvgBody * 0.65) {
        pushPat('BEARISH_ENGULFING', 'ابتلاعية بيعية', 'ابتلاع ↓', 'S.Eng', 'bear', 2, 86);
      }
      if (hasDownContext(i) && c1.isBear && c1.body >= localAvgBody * 0.7 && c2.isBull && c2.op <= c1.cl + gapTol && c2.cl > c1.mid && c2.cl < c1.op) {
        pushPat('PIERCING_LINE', 'خط ثاقب', 'ثاقب', 'Pierce', 'bull', 2, 78);
      }
      if (hasUpContext(i) && c1.isBull && c1.body >= localAvgBody * 0.7 && c2.isBear && c2.op >= c1.cl - gapTol && c2.cl < c1.mid && c2.cl > c1.op) {
        pushPat('DARK_CLOUD_COVER', 'سحابة داكنة', 'سحابة', 'D.Cloud', 'bear', 2, 78);
      }
      if (hasDownContext(i) && c1.isBear && c1.body >= localAvgBody * 0.8 && c2.isBull && c2.body <= c1.body * 0.55 && c2.bodyTop <= c1.bodyTop && c2.bodyBot >= c1.bodyBot) {
        pushPat('BULLISH_HARAMI', 'هارامي صاعد', 'هارامي ↑', 'B.Har', 'bull', 2, 70);
      }
      if (hasUpContext(i) && c1.isBull && c1.body >= localAvgBody * 0.8 && c2.isBear && c2.body <= c1.body * 0.55 && c2.bodyTop <= c1.bodyTop && c2.bodyBot >= c1.bodyBot) {
        pushPat('BEARISH_HARAMI', 'هارامي هابط', 'هارامي ↓', 'S.Har', 'bear', 2, 70);
      }
      if (hasDownContext(i) && c1.isBear && c2.isBull && Math.abs(c1.lo - c2.lo) <= localAtr * 0.15 && c2.body >= localAvgBody * 0.4) {
        pushPat('TWEEZER_BOTTOM', 'ملقط قاع', 'ملقط ↑', 'Twz.B', 'bull', 2, 72);
      }
      if (hasUpContext(i) && c1.isBull && c2.isBear && Math.abs(c1.hi - c2.hi) <= localAtr * 0.15 && c2.body >= localAvgBody * 0.4) {
        pushPat('TWEEZER_TOP', 'ملقط قمة', 'ملقط ↓', 'Twz.T', 'bear', 2, 72);
      }

      // 3. الأنماط الأحادية
      const minWickBody = Math.max(c2.body, localAtr * 0.08);
      if (c2.range >= localAtr * 0.45) {
        if (hasDownContext(i) && c2.lowerWick >= 2.0 * minWickBody && c2.lowerWick >= c2.range * 0.5 && c2.upperWick <= Math.max(c2.body * 0.35, c2.range * 0.14) && c2.bodyBot >= c2.lo + c2.range * 0.55) {
          pushPat('HAMMER', 'مطرقة', 'مطرقة', 'Hammer', 'bull', 1, 66);
        }
        if (hasDownContext(i) && c2.upperWick >= 2.0 * minWickBody && c2.upperWick >= c2.range * 0.5 && c2.lowerWick <= Math.max(c2.body * 0.35, c2.range * 0.14) && c2.bodyTop <= c2.lo + c2.range * 0.45) {
          pushPat('INVERTED_HAMMER', 'مطرقة مقلوبة', 'مقلوبة', 'Inv.Ham', 'bull', 1, 62);
        }
        if (hasUpContext(i) && c2.upperWick >= 2.0 * minWickBody && c2.upperWick >= c2.range * 0.5 && c2.lowerWick <= Math.max(c2.body * 0.35, c2.range * 0.14) && c2.bodyTop <= c2.lo + c2.range * 0.45) {
          pushPat('SHOOTING_STAR', 'شهاب', 'شهاب', 'S.Star', 'bear', 1, 66);
        }
        if (hasUpContext(i) && c2.lowerWick >= 2.0 * minWickBody && c2.lowerWick >= c2.range * 0.5 && c2.upperWick <= Math.max(c2.body * 0.35, c2.range * 0.14) && c2.bodyBot >= c2.lo + c2.range * 0.55) {
          pushPat('HANGING_MAN', 'رجل مشنوق', 'مشنوق', 'Hang', 'bear', 1, 60);
        }
        if (hasDownContext(i) && c2.body <= c2.range * 0.12 && c2.lowerWick >= c2.range * 0.65 && c2.upperWick <= c2.range * 0.22) {
          pushPat('DOJI_DRAGONFLY', 'دوجي يعسوب', 'يعسوب', 'D.Fly', 'bull', 1, 64);
        }
        if (hasUpContext(i) && c2.body <= c2.range * 0.12 && c2.upperWick >= c2.range * 0.65 && c2.lowerWick <= c2.range * 0.22) {
          pushPat('DOJI_GRAVESTONE', 'دوجي شاهد قبر', 'شاهد قبر', 'G.Stone', 'bear', 1, 64);
        }
        if (c2.body <= c2.range * 0.10 && c2.range >= localAtr * 0.55 && (trend[Math.max(0, i - 1)] !== 'flat' || !requireContext)) {
          pushPat('DOJI', 'دوجي', 'دوجي', 'Doji', 'neutral', 1, 52);
        }
      }

      if (c2.body >= c2.range * 0.82 && c2.range >= localAtr * 1.15 && (sensitivity !== 'strict' || volRatio >= 1.1)) {
        if (c2.isBull) {
          pushPat('BULLISH_MARUBOZU', 'ماروبوزو صاعد', 'ماروبوزو ↑', 'Maru ↑', 'bull', 1, 58);
        } else if (c2.isBear) {
          pushPat('BEARISH_MARUBOZU', 'ماروبوزو هابط', 'ماروبوزو ↓', 'Maru ↓', 'bear', 1, 58);
        }
      }

      if (picked.length) {
        picked.sort((a, b) => b._prio - a._prio);
        rawCandidates.push(picked[0]);
      }
    }

    // منع التزاحم والاحتفاظ بأحدث الأنماط (من الأحدث للأقدم ثم عكسها للترتيب الزمني)
    const selected = [];
    const lastIdxByDir = { bull: -999, bear: -999, neutral: -999 };
    for (let k = rawCandidates.length - 1; k >= 0; k--) {
      const p = rawCandidates[k];
      if (Math.abs(lastIdxByDir[p.dir] - p.index) < minGapBars) continue;
      lastIdxByDir[p.dir] = p.index;
      selected.push({
        code: p.code,
        nameAr: p.nameAr,
        shortAr: p.shortAr,
        shortEn: p.shortEn,
        dir: p.dir,
        index: p.index,
        time: p.time,
        price: p.price,
        high: p.high,
        low: p.low,
        strength: p.strength,
        volRatio: p.volRatio,
        barsCount: p.barsCount
      });
      if (selected.length >= maxPatterns) break;
    }

    selected.reverse();
    return selected;
  }

  function detectClassicalPatterns(candles, opts = {}) {
    if (!Array.isArray(candles) || candles.length < 16) return [];
    const n = candles.length;
    const sensitivity = String(opts.sensitivity || 'balanced');
    const maxPatterns = Math.max(1, Math.min(5, parseInt(opts.maxPatterns, 10) || 2));
    const showForming = opts.showForming !== false;
    const lookbackBars = Math.max(40, parseInt(opts.lookbackBars, 10) || 160);
    const windowStart = Math.max(0, n - lookbackBars);

    const { atr, emaSlow } = computeIndicatorsBase(candles);
    const allSwings = extractAdaptiveSwings(candles, atr, sensitivity);
    const swings = allSwings.filter(s => s.index >= windowStart);

    const tolShoulder = sensitivity === 'strict' ? 0.20 : (sensitivity === 'wide' ? 0.36 : 0.28);
    const tolDouble = sensitivity === 'strict' ? 0.018 : (sensitivity === 'wide' ? 0.032 : 0.024);
    const tolCupRim = sensitivity === 'strict' ? 0.032 : (sensitivity === 'wide' ? 0.060 : 0.045);

    const candidates = [];

    const finalizeCandidate = (raw) => {
      const isBull = raw.dir === 'bull';
      const patternEndIdx = Math.max(0, Math.min(n - 1, raw.patternEndIdx));
      const scanFrom = Math.min(n - 1, patternEndIdx + 1);
      let status = 'FORMING';
      let breakoutIdx = n - 1;
      let breakoutPrice = typeof raw.getBreakoutAt === 'function'
        ? raw.getBreakoutAt(n - 1)
        : raw.breakoutPrice;
      let targetHitIdx = -1;

      const invPrice = Number(raw.invalidationPrice);

      // فحص الكسر/الإلغاء/الاختراق/تحقق الهدف من نهاية النمط حتى آخر شمعة
      for (let i = scanFrom; i < n; i++) {
        const c = candles[i];
        const cl = Number(c.close);
        const hi = Number(c.high);
        const lo = Number(c.low);
        const localAtr = Math.max(1e-6, atr[i] || Math.abs(cl) * 0.01);
        const levelAtI = typeof raw.getBreakoutAt === 'function' ? raw.getBreakoutAt(i) : raw.breakoutPrice;
        const projTargetAtI = isBull
          ? levelAtI + raw.height
          : Math.max(0.01, levelAtI - raw.height);

        if (status === 'FORMING') {
          if (Number.isFinite(invPrice)) {
            if ((isBull && cl < invPrice - localAtr * 0.12) || (!isBull && cl > invPrice + localAtr * 0.12)) {
              return null; // تم إلغاء النموذج بالكسر العكسي
            }
          }
          const brokeOut = isBull
            ? (cl > levelAtI + localAtr * 0.06)
            : (cl < levelAtI - localAtr * 0.06);
          if (brokeOut) {
            status = 'BREAKOUT';
            breakoutIdx = i;
            breakoutPrice = levelAtI;
          }
        } else if (status === 'BREAKOUT') {
          if (Number.isFinite(invPrice)) {
            if ((isBull && cl < invPrice - localAtr * 0.12) || (!isBull && cl > invPrice + localAtr * 0.12)) {
              return null;
            }
          }
          const curTarget = isBull
            ? breakoutPrice + raw.height
            : Math.max(0.01, breakoutPrice - raw.height);
          if ((isBull && hi >= curTarget) || (!isBull && lo <= curTarget)) {
            status = 'TARGET_HIT';
            targetHitIdx = i;
            break;
          }
        }
        if (i === n - 1 && status === 'FORMING') {
          breakoutPrice = levelAtI;
          // التأكد من عدم تأخر النموذج غير المخترق أكثر من 24 شمعة
          if (n - 1 - patternEndIdx > 24) return null;
        }
      }

      if (status === 'FORMING' && !showForming) return null;
      if (status === 'TARGET_HIT' && (n - 1 - targetHitIdx) > 15) return null;

      // فحص إضافي على آخر شمعة في حالة التشكيل بالقرب من نقطة النهاية
      if (status === 'FORMING' && Number.isFinite(invPrice)) {
        const lastCl = Number(candles[n - 1].close);
        const lastAtr = Math.max(1e-6, atr[n - 1] || lastCl * 0.01);
        if ((isBull && lastCl < invPrice - lastAtr * 0.12) || (!isBull && lastCl > invPrice + lastAtr * 0.12)) {
          return null;
        }
      }

      const targetPrice = isBull
        ? Number((breakoutPrice + raw.height).toFixed(breakoutPrice < 2 ? 3 : 2))
        : Number(Math.max(0.01, breakoutPrice - raw.height).toFixed(breakoutPrice < 2 ? 3 : 2));
      const cleanBreakout = Number(breakoutPrice.toFixed(breakoutPrice < 2 ? 3 : 2));
      const cleanInv = Number.isFinite(invPrice) ? Number(invPrice.toFixed(invPrice < 2 ? 3 : 2)) : null;

      if (!Number.isFinite(targetPrice) || cleanBreakout <= 0) return null;
      const targetPct = Number((((targetPrice - cleanBreakout) / cleanBreakout) * 100).toFixed(2));
      const curClose = Number(candles[n - 1].close);
      let progressPct = 0;
      if (Math.abs(targetPrice - cleanBreakout) > 1e-9) {
        progressPct = Number((((curClose - cleanBreakout) / (targetPrice - cleanBreakout)) * 100).toFixed(1));
      }
      if (status === 'TARGET_HIT') progressPct = 100;

      const drawEndIdx = status === 'FORMING' ? n - 1 : breakoutIdx;
      const neckline = Array.isArray(raw.neckline)
        ? raw.neckline.map((pt, idx) => idx === raw.neckline.length - 1 && typeof raw.getBreakoutAt === 'function'
          ? { index: drawEndIdx, time: Number(candles[drawEndIdx].time), price: raw.getBreakoutAt(drawEndIdx) }
          : { index: pt.index, time: Number(candles[pt.index]?.time || pt.time), price: pt.price })
        : null;

      const upperLine = Array.isArray(raw.upperLine)
        ? raw.upperLine.map((pt, idx) => idx === 1 && typeof raw.getUpperAt === 'function'
          ? { index: drawEndIdx, time: Number(candles[drawEndIdx].time), price: raw.getUpperAt(drawEndIdx) }
          : { index: pt.index, time: Number(candles[pt.index]?.time || pt.time), price: pt.price })
        : null;

      const lowerLine = Array.isArray(raw.lowerLine)
        ? raw.lowerLine.map((pt, idx) => idx === 1 && typeof raw.getLowerAt === 'function'
          ? { index: drawEndIdx, time: Number(candles[drawEndIdx].time), price: raw.getLowerAt(drawEndIdx) }
          : { index: pt.index, time: Number(candles[pt.index]?.time || pt.time), price: pt.price })
        : null;

      const recencyBonus = Math.max(0, 12 - ((n - 1 - patternEndIdx) * 0.25));
      const structuralBonus = (raw.code === 'BULL_FLAG' || raw.code === 'BEAR_FLAG') ? 0 : 8;
      const score = (status === 'BREAKOUT' ? 22 : (status === 'TARGET_HIT' ? 14 : 6)) + Number(raw.confidence || 70) + recencyBonus + structuralBonus;

      return {
        code: raw.code,
        nameAr: raw.nameAr,
        nameEn: raw.nameEn,
        dir: raw.dir,
        status,
        startIdx: raw.startIdx,
        endIdx: patternEndIdx,
        breakoutIdx,
        startTime: Number(candles[raw.startIdx]?.time || 0),
        endTime: Number(candles[patternEndIdx]?.time || 0),
        breakoutTime: Number(candles[breakoutIdx]?.time || 0),
        breakoutPrice: cleanBreakout,
        targetPrice,
        invalidationPrice: cleanInv,
        height: Number(raw.height.toFixed(cleanBreakout < 2 ? 3 : 2)),
        targetPct,
        progressPct,
        confidence: Math.round(Math.max(55, Math.min(98, raw.confidence || 72))),
        points: raw.points || null,
        neckline,
        upperLine,
        lowerLine,
        cupCurve: raw.cupCurve || null,
        handlePoints: raw.handlePoints || null,
        poleLine: raw.poleLine || null,
        measureFrom: raw.measureFrom || null,
        measureTo: raw.measureTo || null,
        _score: score
      };
    };

    // 1. الرأس والكتفين + الرأس والكتفين المقلوب
    for (let i = 0; i <= swings.length - 5; i++) {
      const p0 = swings[i];
      const p1 = swings[i + 1];
      const p2 = swings[i + 2];
      const p3 = swings[i + 3];
      const p4 = swings[i + 4];
      const span = p4.index - p0.index;
      if (span < 12 || span > 120) continue;

      const midAtr = Math.max(1e-6, atr[p2.index] || Math.abs(p2.price) * 0.01);

      if (p0.type === 'H' && p1.type === 'L' && p2.type === 'H' && p3.type === 'L' && p4.type === 'H') {
        const neckAtHead = linePriceAt(p1, p3, p2.index);
        const height = p2.price - neckAtHead;
        const headLead = p2.price - Math.max(p0.price, p4.price);
        if (height >= 2.0 * midAtr && headLead >= 0.65 * midAtr && headLead >= height * 0.14) {
          const shoulderDiff = Math.abs(p0.price - p4.price);
          const neckTilt = Math.abs(p3.price - p1.price);
          if (shoulderDiff / height <= tolShoulder && neckTilt / height <= 0.35 && p0.price > p1.price && p4.price > p3.price) {
            const sym = 1 - Math.min(1, shoulderDiff / Math.max(1e-6, height * tolShoulder));
            const res = finalizeCandidate({
              code: 'HEAD_AND_SHOULDERS',
              nameAr: 'رأس وكتفين',
              nameEn: 'Head & Shoulders',
              dir: 'bear',
              startIdx: p0.index,
              patternEndIdx: p4.index,
              height,
              invalidationPrice: p4.price,
              getBreakoutAt: (idx) => linePriceAt(p1, p3, idx),
              points: [p0, p1, p2, p3, p4],
              neckline: [p1, p3],
              measureFrom: { index: p2.index, price: p2.price },
              measureTo: { index: p2.index, price: neckAtHead },
              confidence: 74 + sym * 18
            });
            if (res) candidates.push(res);
          }
        }
      } else if (p0.type === 'L' && p1.type === 'H' && p2.type === 'L' && p3.type === 'H' && p4.type === 'L') {
        const neckAtHead = linePriceAt(p1, p3, p2.index);
        const height = neckAtHead - p2.price;
        const headLead = Math.min(p0.price, p4.price) - p2.price;
        if (height >= 2.0 * midAtr && headLead >= 0.65 * midAtr && headLead >= height * 0.14) {
          const shoulderDiff = Math.abs(p0.price - p4.price);
          const neckTilt = Math.abs(p3.price - p1.price);
          if (shoulderDiff / height <= tolShoulder && neckTilt / height <= 0.35 && p0.price < p1.price && p4.price < p3.price) {
            const sym = 1 - Math.min(1, shoulderDiff / Math.max(1e-6, height * tolShoulder));
            const res = finalizeCandidate({
              code: 'INVERSE_HEAD_AND_SHOULDERS',
              nameAr: 'رأس وكتفين مقلوب',
              nameEn: 'Inv. H&S',
              dir: 'bull',
              startIdx: p0.index,
              patternEndIdx: p4.index,
              height,
              invalidationPrice: p4.price,
              getBreakoutAt: (idx) => linePriceAt(p1, p3, idx),
              points: [p0, p1, p2, p3, p4],
              neckline: [p1, p3],
              measureFrom: { index: p2.index, price: p2.price },
              measureTo: { index: p2.index, price: neckAtHead },
              confidence: 74 + sym * 18
            });
            if (res) candidates.push(res);
          }
        }
      }
    }

    // 2. القمة المزدوجة والقاع المزدوج
    for (let i = 0; i <= swings.length - 3; i++) {
      const p0 = swings[i];
      const p1 = swings[i + 1];
      const p2 = swings[i + 2];
      const span = p2.index - p0.index;
      if (span < 6 || span > 65) continue;
      const localAtr = Math.max(1e-6, atr[p2.index] || Math.abs(p2.price) * 0.01);

      if (p0.type === 'H' && p1.type === 'L' && p2.type === 'H') {
        const avgTop = (p0.price + p2.price) / 2;
        const diff = Math.abs(p0.price - p2.price);
        const height = avgTop - p1.price;
        if (diff <= Math.max(avgTop * tolDouble, localAtr * 0.9) && height >= 1.8 * localAtr) {
          const res = finalizeCandidate({
            code: 'DOUBLE_TOP',
            nameAr: 'قمة مزدوجة',
            nameEn: 'Double Top',
            dir: 'bear',
            startIdx: p0.index,
            patternEndIdx: p2.index,
            height,
            breakoutPrice: p1.price,
            invalidationPrice: Math.max(p0.price, p2.price),
            points: [p0, p1, p2],
            neckline: [p1, { index: p2.index, price: p1.price }],
            measureFrom: { index: p2.index, price: avgTop },
            measureTo: { index: p2.index, price: p1.price },
            confidence: 70 + (1 - Math.min(1, diff / Math.max(1e-6, avgTop * tolDouble))) * 16
          });
          if (res) candidates.push(res);
        }
      } else if (p0.type === 'L' && p1.type === 'H' && p2.type === 'L') {
        const avgBot = (p0.price + p2.price) / 2;
        const diff = Math.abs(p0.price - p2.price);
        const height = p1.price - avgBot;
        if (diff <= Math.max(avgBot * tolDouble, localAtr * 0.9) && height >= 1.8 * localAtr) {
          const res = finalizeCandidate({
            code: 'DOUBLE_BOTTOM',
            nameAr: 'قاع مزدوج',
            nameEn: 'Double Bottom',
            dir: 'bull',
            startIdx: p0.index,
            patternEndIdx: p2.index,
            height,
            breakoutPrice: p1.price,
            invalidationPrice: Math.min(p0.price, p2.price),
            points: [p0, p1, p2],
            neckline: [p1, { index: p2.index, price: p1.price }],
            measureFrom: { index: p2.index, price: avgBot },
            measureTo: { index: p2.index, price: p1.price },
            confidence: 70 + (1 - Math.min(1, diff / Math.max(1e-6, avgBot * tolDouble))) * 16
          });
          if (res) candidates.push(res);
        }
      }
    }

    // 3. الكوب والعروة (Cup & Handle)
    const highSwings = swings.filter(s => s.type === 'H');
    for (let a = 0; a < highSwings.length; a++) {
      for (let b = a + 1; b < highSwings.length; b++) {
        const leftRim = highSwings[a];
        const rightRim = highSwings[b];
        const cupSpan = rightRim.index - leftRim.index;
        if (cupSpan < 12 || cupSpan > 95) continue;

        const rimPrice = Math.max(leftRim.price, rightRim.price);
        const rimDiff = Math.abs(leftRim.price - rightRim.price);
        const localAtr = Math.max(1e-6, atr[rightRim.index] || rimPrice * 0.01);
        if (rimDiff > Math.max(rimPrice * tolCupRim, localAtr * 1.2)) continue;

        let cupBottom = null;
        let maxInteriorHigh = -Infinity;
        for (let k = leftRim.index + 1; k < rightRim.index; k++) {
          const lo = Number(candles[k].low);
          const hi = Number(candles[k].high);
          if (hi > maxInteriorHigh) maxInteriorHigh = hi;
          if (!cupBottom || lo < cupBottom.price) {
            cupBottom = { type: 'L', index: k, time: Number(candles[k].time), price: lo };
          }
        }
        if (!cupBottom) continue;
        if (maxInteriorHigh > rimPrice * 1.015) continue;

        const relBottomPos = (cupBottom.index - leftRim.index) / cupSpan;
        if (relBottomPos < 0.20 || relBottomPos > 0.80) continue;

        const cupDepth = rimPrice - cupBottom.price;
        if (cupDepth < 2.2 * localAtr || cupDepth / rimPrice > 0.48) continue;

        // فحص استدارة الكوب: منتصف الكوب أقل من الحافتين
        const q1 = Math.floor(leftRim.index + cupSpan * 0.25);
        const q3 = Math.floor(leftRim.index + cupSpan * 0.75);
        const leftMidPrice = Math.min(Number(candles[q1].close), Number(candles[q1].low));
        const rightMidPrice = Math.min(Number(candles[q3].close), Number(candles[q3].low));
        if (leftMidPrice >= rimPrice * 0.995 || rightMidPrice >= rimPrice * 0.995) continue;

        // إيجاد العروة بعد الحافة اليمنى
        const maxHandleLen = Math.max(6, Math.min(26, Math.floor(cupSpan * 0.45)));
        const handleSearchEnd = Math.min(n - 1, rightRim.index + maxHandleLen);
        if (handleSearchEnd - rightRim.index < 3) continue;

        let handleLow = null;
        let handleEndIdx = handleSearchEnd;
        for (let k = rightRim.index + 1; k <= handleSearchEnd; k++) {
          const lo = Number(candles[k].low);
          const cl = Number(candles[k].close);
          if (!handleLow || lo < handleLow.price) {
            handleLow = { type: 'L', index: k, time: Number(candles[k].time), price: lo };
          }
          if (k >= rightRim.index + 3 && cl > rimPrice + localAtr * 0.06) {
            handleEndIdx = k - 1;
            break;
          }
        }
        if (!handleLow || handleLow.index <= rightRim.index) continue;
        const handlePullback = rimPrice - handleLow.price;
        if (handlePullback <= localAtr * 0.25 || handlePullback > cupDepth * 0.52) continue;

        const handleEndCl = Number(candles[handleEndIdx].close);
        const cupCurve = [
          { index: leftRim.index, price: leftRim.price },
          { index: q1, price: (Number(candles[q1].low) + Number(candles[q1].close)) / 2 },
          { index: cupBottom.index, price: cupBottom.price },
          { index: q3, price: (Number(candles[q3].low) + Number(candles[q3].close)) / 2 },
          { index: rightRim.index, price: rightRim.price }
        ];
        const handlePoints = [
          { index: rightRim.index, price: rightRim.price },
          { index: handleLow.index, price: handleLow.price },
          { index: handleEndIdx, price: Math.min(rimPrice, Math.max(handleLow.price, handleEndCl)) }
        ];

        const roundQuality = 1 - Math.min(1, rimDiff / Math.max(1e-6, rimPrice * tolCupRim));
        const res = finalizeCandidate({
          code: 'CUP_AND_HANDLE',
          nameAr: 'كوب وعروة',
          nameEn: 'Cup & Handle',
          dir: 'bull',
          startIdx: leftRim.index,
          patternEndIdx: handleEndIdx,
          height: cupDepth,
          breakoutPrice: rimPrice,
          invalidationPrice: handleLow.price,
          points: [leftRim, cupBottom, rightRim, handleLow],
          neckline: [{ index: leftRim.index, price: rimPrice }, { index: handleEndIdx, price: rimPrice }],
          cupCurve,
          handlePoints,
          measureFrom: { index: cupBottom.index, price: cupBottom.price },
          measureTo: { index: cupBottom.index, price: rimPrice },
          confidence: 76 + roundQuality * 18
        });
        if (res) candidates.push(res);
      }
    }

    // 4. المثلثات والأوتاد (Triangles & Wedges)
    for (let i = 0; i <= swings.length - 4; i++) {
      const slice = swings.slice(i, i + 4);
      const highs = slice.filter(s => s.type === 'H');
      const lows = slice.filter(s => s.type === 'L');
      if (highs.length !== 2 || lows.length !== 2) continue;
      const [h1, h2] = highs;
      const [l1, l2] = lows;
      const startIdx = Math.min(h1.index, l1.index);
      const endIdx = Math.max(h2.index, l2.index);
      const span = endIdx - startIdx;
      if (span < 10 || span > 80) continue;
      if (h2.index - h1.index < 3 || l2.index - l1.index < 3) continue;

      const localAtr = Math.max(1e-6, atr[endIdx] || Math.abs(h2.price) * 0.01);
      const getUpperAt = (idx) => linePriceAt(h1, h2, idx);
      const getLowerAt = (idx) => linePriceAt(l1, l2, idx);

      const upperStart = getUpperAt(startIdx);
      const lowerStart = getLowerAt(startIdx);
      const upperEnd = getUpperAt(endIdx);
      const lowerEnd = getLowerAt(endIdx);
      const baseHeight = upperStart - lowerStart;
      const endWidth = upperEnd - lowerEnd;

      if (baseHeight < 1.8 * localAtr || endWidth <= 0 || endWidth > baseHeight * 0.68) continue;

      // التحقق من احتواء الشموع الوسيطة داخل الضلعين دون خروقات كبيرة
      let violations = 0;
      for (let k = startIdx; k <= endIdx; k++) {
        const cl = Number(candles[k].close);
        if (cl > getUpperAt(k) + localAtr * 0.25 || cl < getLowerAt(k) - localAtr * 0.25) {
          violations++;
        }
      }
      if (violations > (sensitivity === 'wide' ? 2 : 1)) continue;

      const slopeHighNorm = ((h2.price - h1.price) / (h2.index - h1.index)) / localAtr;
      const slopeLowNorm = ((l2.price - l1.price) / (l2.index - l1.index)) / localAtr;

      let code = '';
      let nameAr = '';
      let nameEn = '';
      let dir = '';

      if (Math.abs(slopeHighNorm) <= 0.045 && slopeLowNorm >= 0.025) {
        code = 'ASCENDING_TRIANGLE';
        nameAr = 'مثلث صاعد';
        nameEn = 'Ascending Triangle';
        dir = 'bull';
      } else if (Math.abs(slopeLowNorm) <= 0.045 && slopeHighNorm <= -0.025) {
        code = 'DESCENDING_TRIANGLE';
        nameAr = 'مثلث هابط';
        nameEn = 'Descending Triangle';
        dir = 'bear';
      } else if (slopeHighNorm < -0.025 && slopeLowNorm < -0.008 && slopeHighNorm < slopeLowNorm) {
        code = 'FALLING_WEDGE';
        nameAr = 'وتد هابط (صاعد)';
        nameEn = 'Falling Wedge';
        dir = 'bull';
      } else if (slopeHighNorm > 0.008 && slopeLowNorm > 0.025 && slopeLowNorm > slopeHighNorm) {
        code = 'RISING_WEDGE';
        nameAr = 'وتد صاعد (هابط)';
        nameEn = 'Rising Wedge';
        dir = 'bear';
      } else if (slopeHighNorm <= -0.020 && slopeLowNorm >= 0.020) {
        code = 'SYMMETRICAL_TRIANGLE';
        nameAr = 'مثلث متماثل';
        nameEn = 'Symmetrical Triangle';
        // تحديد الاتجاه وفق الاختراق الفعلي أو الاتجاه السابق للنمط
        const preIdx = Math.max(0, startIdx - 1);
        const lastCl = Number(candles[n - 1].close);
        const lastUp = getUpperAt(n - 1);
        const lastLo = getLowerAt(n - 1);
        if (lastCl > lastUp) dir = 'bull';
        else if (lastCl < lastLo) dir = 'bear';
        else dir = Number(candles[startIdx].close) >= emaSlow[preIdx] ? 'bull' : 'bear';
      }

      if (!code) continue;

      const isBull = dir === 'bull';
      const invPrice = isBull ? l2.price : h2.price;
      const convRatio = 1 - Math.min(1, endWidth / baseHeight);

      const res = finalizeCandidate({
        code,
        nameAr,
        nameEn,
        dir,
        startIdx,
        patternEndIdx: endIdx,
        height: baseHeight,
        invalidationPrice: invPrice,
        getBreakoutAt: isBull ? getUpperAt : getLowerAt,
        getUpperAt,
        getLowerAt,
        points: [h1, h2, l1, l2],
        upperLine: [{ index: startIdx, price: upperStart }, { index: endIdx, price: upperEnd }],
        lowerLine: [{ index: startIdx, price: lowerStart }, { index: endIdx, price: lowerEnd }],
        measureFrom: { index: startIdx, price: isBull ? lowerStart : upperStart },
        measureTo: { index: startIdx, price: isBull ? upperStart : lowerStart },
        confidence: 68 + convRatio * 22
      });
      if (res) candidates.push(res);
    }

    // 5. الأعلام الصاعدة والهابطة (Bull & Bear Flags)
    for (let poleStart = windowStart; poleStart < n - 10; poleStart++) {
      for (let poleLen = 4; poleLen <= 14; poleLen++) {
        const poleEnd = poleStart + poleLen;
        if (poleEnd >= n - 4) break;
        const pStartCl = Number(candles[poleStart].open);
        const pEndHi = Number(candles[poleEnd].high);
        const pEndLo = Number(candles[poleEnd].low);
        const localAtr = Math.max(1e-6, atr[poleEnd] || pStartCl * 0.01);

        let poleMaxHigh = -Infinity;
        let poleMinLow = Infinity;
        for (let k = poleStart; k <= poleEnd; k++) {
          const kh = Number(candles[k].high);
          const kl = Number(candles[k].low);
          if (kh > poleMaxHigh) poleMaxHigh = kh;
          if (kl < poleMinLow) poleMinLow = kl;
        }
        const bullPoleH = pEndHi - poleMinLow;
        const bearPoleH = poleMaxHigh - pEndLo;

        const checkFlag = (isBull, poleH, poleFromPrice, poleToPrice) => {
          if (poleH < 3.2 * localAtr) return;
          if (isBull && pEndHi < poleMaxHigh - localAtr * 0.05) return;
          if (!isBull && pEndLo > poleMinLow + localAtr * 0.05) return;
          const flagEnd = Math.min(n - 1, poleEnd + 14);
          if (flagEnd - poleEnd < 4) return;

          let fHigh = -Infinity;
          let fLow = Infinity;
          let actualEnd = poleEnd + 4;
          for (let k = poleEnd + 1; k <= flagEnd; k++) {
            const hi = Number(candles[k].high);
            const lo = Number(candles[k].low);
            const cl = Number(candles[k].close);
            if (isBull && k >= poleEnd + 4 && cl > pEndHi + localAtr * 0.08) {
              actualEnd = k - 1;
              break;
            }
            if (!isBull && k >= poleEnd + 4 && cl < pEndLo - localAtr * 0.08) {
              actualEnd = k - 1;
              break;
            }
            if (hi > fHigh) fHigh = hi;
            if (lo < fLow) fLow = lo;
            actualEnd = k;
          }

          if (actualEnd - poleEnd < 4) return;
          if (isBull && fHigh > pEndHi + localAtr * 0.15) return;
          if (!isBull && fLow < pEndLo - localAtr * 0.15) return;
          const retrace = isBull ? (poleToPrice - fLow) / poleH : (fHigh - poleToPrice) / poleH;
          if (retrace < 0.14 || retrace > 0.50) return;

          const startFlagHigh = Number(candles[poleEnd + 1].high);
          const endFlagHigh = Number(candles[actualEnd].high);
          const startFlagLow = Number(candles[poleEnd + 1].low);
          const endFlagLow = Number(candles[actualEnd].low);

          if (isBull && endFlagHigh > startFlagHigh + localAtr * 0.2) return;
          if (!isBull && endFlagLow < startFlagLow - localAtr * 0.2) return;

          const getUpperAt = (idx) => linePriceAt(
            { index: poleEnd, price: Math.max(pEndHi, startFlagHigh) },
            { index: actualEnd, price: endFlagHigh },
            idx
          );
          const getLowerAt = (idx) => linePriceAt(
            { index: poleEnd, price: Math.min(pEndLo, startFlagLow) },
            { index: actualEnd, price: endFlagLow },
            idx
          );

          const res = finalizeCandidate({
            code: isBull ? 'BULL_FLAG' : 'BEAR_FLAG',
            nameAr: isBull ? 'علم صاعد' : 'علم هابط',
            nameEn: isBull ? 'Bull Flag' : 'Bear Flag',
            dir: isBull ? 'bull' : 'bear',
            startIdx: poleStart,
            patternEndIdx: actualEnd,
            height: poleH,
            invalidationPrice: isBull ? fLow : fHigh,
            getBreakoutAt: isBull ? getUpperAt : getLowerAt,
            getUpperAt,
            getLowerAt,
            poleLine: [
              { index: poleStart, price: poleFromPrice },
              { index: poleEnd, price: poleToPrice }
            ],
            upperLine: [
              { index: poleEnd, price: Math.max(pEndHi, startFlagHigh) },
              { index: actualEnd, price: endFlagHigh }
            ],
            lowerLine: [
              { index: poleEnd, price: Math.min(pEndLo, startFlagLow) },
              { index: actualEnd, price: endFlagLow }
            ],
            measureFrom: { index: poleStart, price: poleFromPrice },
            measureTo: { index: poleEnd, price: poleToPrice },
            confidence: 73 + (1 - Math.abs(retrace - 0.32) * 2) * 14
          });
          if (res) candidates.push(res);
        };

        if (Number(candles[poleEnd].close) > pStartCl && bullPoleH >= 3.2 * localAtr) {
          checkFlag(true, bullPoleH, Number(candles[poleStart].low), pEndHi);
        }
        if (Number(candles[poleEnd].close) < pStartCl && bearPoleH >= 3.2 * localAtr) {
          checkFlag(false, bearPoleH, Number(candles[poleStart].high), pEndLo);
        }
      }
    }

    if (!candidates.length) return [];

    // فرز تنازلي ومنع التداخل المفرط على نفس النطاق الزمني
    candidates.sort((a, b) => b._score - a._score);
    const chosen = [];
    for (const cand of candidates) {
      let overlaps = false;
      for (const prev of chosen) {
        const interStart = Math.max(cand.startIdx, prev.startIdx);
        const interEnd = Math.min(cand.endIdx, prev.endIdx);
        if (interEnd > interStart) {
          const interLen = interEnd - interStart;
          const minLen = Math.max(1, Math.min(cand.endIdx - cand.startIdx, prev.endIdx - prev.startIdx));
          if (interLen / minLen > 0.55) {
            overlaps = true;
            break;
          }
        }
      }
      if (overlaps) continue;
      const clean = Object.assign({}, cand);
      delete clean._score;
      chosen.push(clean);
      if (chosen.length >= maxPatterns) break;
    }

    return chosen;
  }

  const api = {
    computeIndicatorsBase,
    extractAdaptiveSwings,
    linePriceAt,
    detectPriceActionPatterns,
    detectClassicalPatterns
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (globalScope) {
    globalScope.EGXPatternEngine = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
