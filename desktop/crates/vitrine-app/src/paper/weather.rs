//! One asynchronous feed per desktop. Only the host sees geographic coordinates.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};
use vitrine_widgets::paths::config_path;

#[derive(Debug, Serialize, Deserialize, Clone)]
struct Place {
    city: String,
    region: String,
    name: String,
    #[serde(default)]
    zone: String,
    lat: f64,
    lon: f64,
    forecast: Option<Forecast>,
}
#[derive(Debug, Serialize, Deserialize, Clone)]
struct Forecast {
    temperature: i16,
    code: u8,
    night: bool,
    days: Vec<Day>,
    time: i64,
}
#[derive(Debug, Serialize, Deserialize, Clone)]
struct Day {
    date: String,
    low: i16,
    high: i16,
    code: u8,
}

fn path() -> std::path::PathBuf {
    config_path().with_file_name("wallpaper-weather.json")
}

fn cache(city: &str) -> Option<Place> {
    let info: Place = serde_json::from_slice(&std::fs::read(path()).ok()?).ok()?;
    (info.city == city
        && (-90.0..=90.0).contains(&info.lat)
        && (-180.0..=180.0).contains(&info.lon))
    .then_some(info)
}

pub fn location(city: &str) -> Option<(f64, f64, chrono_tz::Tz)> {
    let p = cache(city)?;
    Some((
        p.lat,
        p.lon,
        p.zone.parse().ok().or_else(|| {
            (p.zone.is_empty() && (73.0..=135.).contains(&p.lon))
                .then_some(chrono_tz::Asia::Shanghai)
        })?,
    ))
}
pub fn status(city: &str) -> String {
    let Some(w) = cache(city) else {
        return "等待城市数据 · 请检查网络和城市名称".into();
    };
    let at = w
        .forecast
        .and_then(|f| chrono::DateTime::from_timestamp(f.time, 0))
        .map(|d| {
            d.with_timezone(&chrono::Local)
                .format(" · 天气更新 %m/%d %H:%M")
                .to_string()
        })
        .unwrap_or_default();
    format!("{} {}{}", w.region, w.name, at)
}

fn temperature(value: &Value) -> Option<i16> {
    let n = value.as_f64()?;
    (-100.0..=75.0).contains(&n).then_some(n.round() as i16)
}
fn code(value: &Value) -> Option<u8> {
    let n = value.as_u64()?;
    (n <= 99).then_some(n as u8)
}

fn forecast(value: &Value, time: i64) -> Option<Forecast> {
    let current = &value["current"];
    let daily = &value["daily"];
    let days = (0..5)
        .filter_map(|i| {
            let date = daily["time"][i].as_str()?;
            chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").ok()?;
            let low = temperature(&daily["temperature_2m_min"][i])?;
            let high = temperature(&daily["temperature_2m_max"][i])?;
            (low <= high).then_some(Day {
                date: date.to_string(),
                low,
                high,
                code: code(&daily["weather_code"][i])?,
            })
        })
        .collect();
    Some(Forecast {
        temperature: temperature(&current["temperature_2m"])?,
        code: code(&current["weather_code"])?,
        night: current["is_day"].as_u64()? == 0,
        days,
        time,
    })
}

fn get(agent: &ureq::Agent, url: &str) -> Option<Value> {
    let mut response = agent.get(url).call().ok()?;
    let data = response
        .body_mut()
        .with_config()
        .limit(65536)
        .read_to_vec()
        .ok()?;
    serde_json::from_slice(&data).ok()
}

fn request(city: &str, saved: Option<Place>, card: bool) -> Option<(Place, bool)> {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .tls_config(
            TlsConfig::builder()
                .provider(TlsProvider::NativeTls)
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .timeout_global(Some(Duration::from_secs(9)))
        .max_redirects(0)
        .build()
        .into();
    let mut place = if let Some(old) = saved {
        old
    } else {
        let mut url =
            url::Url::parse("https://geocoding-api.open-meteo.com/v1/search?count=1&language=zh")
                .ok()?;
        let query = city.replace('，', ",");
        let (name, region) = query.split_once(',').unwrap_or((&query, ""));
        let name = name.trim().strip_suffix('市').unwrap_or(name.trim());
        let name = if region.trim().is_empty() {
            name.to_owned()
        } else {
            format!("{},{}", name, region.trim())
        };
        url.query_pairs_mut().append_pair("name", &name);
        let loc = get(&agent, url.as_str())?;
        let item = &loc["results"][0];
        Place {
            city: city.to_owned(),
            region: item["admin1"].as_str().unwrap_or("").into(),
            name: item["name"].as_str()?.into(),
            zone: item["timezone"].as_str().unwrap_or_default().into(),
            lat: item["latitude"].as_f64()?,
            lon: item["longitude"].as_f64()?,
            forecast: None,
        }
    };
    if card {
        let value = get(
            &agent,
            &format!(
                "https://api.open-meteo.com/v1/forecast?latitude={:.2}&longitude={:.2}&current=temperature_2m,weather_code,is_day&daily=weather_code,temperature_2m_min,temperature_2m_max&timezone=auto&forecast_days=5",
                place.lat, place.lon
            ),
        );
        let Some(report) = value.and_then(|v| forecast(&v, chrono::Utc::now().timestamp())) else {
            // Even when the forecast service fails, the location still drives daylight.
            return Some((place, false));
        };
        place.forecast = Some(report);
    }
    Some((place, true))
}

// A city change must never show the old city's report. Stale data is labelled,
// and historical temperatures disappear entirely after one day.
fn projection(city: &str, place: Option<&Place>, failed: bool, now: i64) -> Value {
    if city.is_empty() {
        return json!({"state":"unset"});
    }
    let loading = if failed { "unavailable" } else { "loading" };
    let Some((p, f)) = place
        .filter(|p| p.city == city)
        .and_then(|p| p.forecast.as_ref().map(|f| (p, f)))
    else {
        return json!({"state":loading});
    };
    let age = now.saturating_sub(f.time);
    if !(0..86400).contains(&age) {
        return json!({"state":loading});
    }
    let zone = p.zone.parse().unwrap_or(chrono_tz::Asia::Shanghai);
    let local = chrono::DateTime::from_timestamp(now, 0)
        .unwrap_or_default()
        .with_timezone(&zone);
    let today = local.format("%Y-%m-%d").to_string();
    let days: Vec<_> = f.days.iter().filter(|d| d.date >= today).collect();
    let stamp = chrono::DateTime::from_timestamp(f.time, 0)
        .unwrap_or_default()
        .with_timezone(&zone);
    let at = stamp
        .format(if local.date_naive() != stamp.date_naive() {
            "昨日 %H:%M"
        } else {
            "%H:%M"
        })
        .to_string();
    json!({"state": if failed || age>=4200 {"cached"}else{"ready"},
      "name":p.name, "temperature":f.temperature, "code":f.code,"night":f.night,
      "today":today,"days":days,"at":at})
}

#[derive(Default)]
pub(crate) struct Feed {
    city: String,
    card: bool,
    place: Option<Place>,
    failed: bool,
    next: Option<Instant>,
    worker: Option<Receiver<Option<(Place, bool)>>>,
    minute: i64,
    pub revision: u64,
    pub payload: Value,
}

impl Feed {
    pub fn poll(&mut self, city: &str, paused: bool, card: bool) -> Option<(f64, f64)> {
        let now = Instant::now();
        let utc = chrono::Utc::now().timestamp();
        let mut changed = self.city != city || self.card != card;
        if changed {
            let place = if city.is_empty() { None } else { cache(city) };
            let age = place
                .as_ref()
                .and_then(|p| p.forecast.as_ref())
                .map(|f| utc.saturating_sub(f.time));
            let next = age
                .filter(|a| (0..3600).contains(a))
                .map(|a| now + Duration::from_secs((3600 - a) as u64));
            *self = Self {
                city: city.into(),
                card,
                place,
                next,
                revision: self.revision,
                ..Self::default()
            };
        }
        if let Some(rx) = &self.worker {
            match rx.try_recv() {
                Ok(result) => {
                    self.failed = true;
                    if let Some((p, ok)) = result {
                        if let Ok(data) = serde_json::to_vec(&p) {
                            let _ = vitrine_widgets::atomic_write(&path(), &data);
                        }
                        self.place = Some(p);
                        self.failed = !ok;
                    }
                    self.worker = None;
                    changed = true;
                }
                Err(mpsc::TryRecvError::Disconnected) => {
                    self.worker = None;
                    self.failed = true;
                    changed = true;
                }
                Err(mpsc::TryRecvError::Empty) => {}
            }
        }
        if !paused
            && !city.is_empty()
            && self.worker.is_none()
            && (card || self.place.is_none())
            && (self.next.is_none_or(|t| now >= t)
                || self
                    .place
                    .as_ref()
                    .and_then(|p| p.forecast.as_ref())
                    .is_some_and(|f| utc.saturating_sub(f.time) >= 4200 && !self.failed))
        {
            let (tx, rx) = mpsc::channel();
            let name = city.to_owned();
            let prev = self.place.clone();
            self.next = Some(now + Duration::from_secs(900));
            if std::thread::Builder::new()
                .name("city-weather".to_owned())
                .spawn(move || {
                    let _ = tx.send(request(&name, prev, card));
                })
                .is_ok()
            {
                self.worker = Some(rx)
            } else {
                self.failed = true;
                changed = true;
            }
        } else if changed
            && !self.failed
            && self.worker.is_none()
            && self.place.is_some()
            && self.card
        {
            let age = self
                .place
                .as_ref()
                .and_then(|p| p.forecast.as_ref())
                .map_or(3600, |f| utc.saturating_sub(f.time));
            self.next = Some(now + Duration::from_secs(3600 - age.clamp(0, 3600) as u64));
        }
        if card && (changed || self.minute != utc / 60 || self.payload.is_null()) {
            self.minute = utc / 60;
            let data = projection(city, self.place.as_ref(), self.failed, utc);
            if changed || self.payload != data {
                self.revision = self.revision.wrapping_add(1);
                self.payload = data;
            }
        }
        self.place.as_ref().map(|p| (p.lat, p.lon))
    }
    pub fn timeout(&self) -> u32 {
        if self.worker.is_some() {
            500
        } else if !self.city.is_empty() {
            30000
        } else {
            u32::MAX
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_weather_worker_by_default() {
        let mut feed = Feed::default();
        assert_eq!(feed.poll("", false, true), None);
        assert_eq!(feed.payload["state"], "unset");
        assert!(feed.worker.is_none());
    }
    #[test]
    fn one_projection_for_multiple_widgets_hides_location_and_old_weather() {
        let now = 1_700_000_000;
        let weather = json!({"current":{"temperature_2m":-0.6,"weather_code":3,"is_day":0},
          "daily":{"time":["2023-11-14","2023-11-15","2023-11-16"],"temperature_2m_min":[0,-2,null],"temperature_2m_max":[4,5,7],"weather_code":[3,95,0]}});
        let p = Place {
            zone: "Asia/Shanghai".into(),
            city: "杭州".into(),
            region: "浙江".into(),
            name: "杭州".into(),
            lon: 120.0,
            lat: 30.0,
            forecast: forecast(&weather, now),
        };
        let v = projection("杭州", Some(&p), false, now);
        assert_eq!(v["temperature"], -1);
        assert_eq!(v["night"], true);
        assert_eq!(v["state"], "ready");
        assert_eq!(v["days"].as_array().unwrap().len(), 1);
        assert_eq!(v["days"][0]["high"], 5);
        assert!(v.get("lat").is_none() && v.get("lon").is_none());
        assert_eq!(projection("杭州", Some(&p), true, now)["state"], "cached");
        assert_eq!(
            projection("杭州", Some(&p), true, now + 86400)["state"],
            "unavailable"
        );
        assert_eq!(projection("天津", Some(&p), false, now)["state"], "loading");
        assert!(
            forecast(
                &json!({"current":{"temperature_2m":99,"weather_code":0,"is_day":1}}),
                now
            )
            .is_none()
        );
    }
    #[test]
    #[ignore = "Manual weather integration check, city name only"]
    fn live_weather() {
        let (p, ok) = request("杭州", None, true).expect("Open-Meteo geocoder unavailable");
        assert!(ok);
        assert_eq!(p.forecast.unwrap().days.len(), 5);
    }
}
