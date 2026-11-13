pub mod dev_guide;
pub mod discussion;
pub mod governance;
pub mod identity;
pub mod schedules;
pub mod sync;

use crate::state::AppState;
use axum::Router;

pub fn router(state: AppState) -> Router {
    let api = identity::router()
        .merge(schedules::router())
        .merge(discussion::router())
        .merge(governance::router())
        .merge(sync::router());
    Router::new()
        .nest("/api/v1", api)
        .route("/api/dev-guide", axum::routing::get(dev_guide::get_dev_guide))
        .fallback(|| async { crate::error::ApiError::not_found() })
        .layer(axum::middleware::from_fn(crate::error::request_id_middleware))
        .layer(tower_http::compression::CompressionLayer::new().gzip(true))
        .with_state(state)
}