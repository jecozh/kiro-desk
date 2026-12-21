//! Shared office REST route matching `server/src/routes/office.ts`.

use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use axum::response::{IntoResponse, Response};

use crate::protocol::OfficeSessionsResponse;
use crate::state::AppState;

pub async fn get_office(State(state): State<Arc<AppState>>) -> Response {
    let snapshot: OfficeSessionsResponse = state.manager.office_hub().snapshot();
    Json(snapshot).into_response()
}
