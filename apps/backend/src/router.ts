import * as deviceController from "./controllers/device.controller";
import * as widgetController from "./controllers/widget.controller";
import * as displayController from "./controllers/display.controller";
import * as logsController from "./controllers/logs.controller";
import * as spotifyController from "./controllers/spotify.controller";
import * as agentsController from "./controllers/agents.controller";
import * as pixelartController from "./controllers/pixelart.controller";

export const router = async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  const { pathname } = url;
  const { method } = req;

  // POST /devices - Create a device
  if (pathname === "/devices" && method === "POST") {
    return deviceController.createDevice(req);
  }

  // GET /stops/search - Search for GTFS stops
  if (pathname === "/stops/search" && method === "GET") {
    return deviceController.searchStops(req);
  }

  // GET /stops/:stopId/routes - Get routes that serve a stop
  const stopRoutesMatch = pathname.match(/^\/stops\/([^\/]+)\/routes$/);
  if (stopRoutesMatch && method === "GET") {
    const stopId = stopRoutesMatch[1];
    return deviceController.getStopRoutes(stopId);
  }

  // POST /devices/:deviceId/subscribe - Subscribe a device to a stop
  const subscribeMatch = pathname.match(/^\/devices\/([^\/]+)\/subscribe$/);
  if (subscribeMatch && method === "POST") {
    const deviceId = subscribeMatch[1];
    return deviceController.createSubscription(req, deviceId);
  }

  // DELETE /devices/:deviceId/subscriptions/:subscriptionId - Delete a subscription
  const deleteMatch = pathname.match(/^\/devices\/([^\/]+)\/subscriptions\/([^\/]+)$/);
  if (deleteMatch && method === "DELETE") {
    const deviceId = deleteMatch[1];
    const subscriptionId = parseInt(deleteMatch[2]);
    return deviceController.deleteSubscription(deviceId, subscriptionId);
  }

  // GET /devices/:deviceId/subscriptions - List subscriptions for a device
  const listMatch = pathname.match(/^\/devices\/([^\/]+)\/subscriptions$/);
  if (listMatch && method === "GET") {
    const deviceId = listMatch[1];
    return deviceController.listSubscriptions(deviceId);
  }

  // GET /devices/:deviceId/data - Get device data
  const dataMatch = pathname.match(/^\/devices\/([^\/]+)\/data$/);
  if (dataMatch && method === "GET") {
    const deviceId = dataMatch[1];
    return deviceController.getDeviceData(deviceId);
  }

  // GET /devices/:deviceId/display - Pre-rendered frames for the microcontroller
  const displayMatch = pathname.match(/^\/devices\/([^\/]+)\/display$/);
  if (displayMatch && method === "GET") {
    console.log("Display request for device:", displayMatch[1]);
    const deviceId = displayMatch[1];
    return displayController.getDisplay(req, deviceId);
  }

  // PUT /devices/:deviceId/settings - Brightness and on/off
  const settingsMatch = pathname.match(/^\/devices\/([^\/]+)\/settings$/);
  if (settingsMatch && method === "PUT") {
    const deviceId = settingsMatch[1];
    return displayController.updateSettings(req, deviceId);
  }

  // GET /devices/:deviceId/preview.png - Same frames as a PNG, for debugging/dashboard
  const previewMatch = pathname.match(/^\/devices\/([^\/]+)\/preview\.png$/);
  if (previewMatch && method === "GET") {
    const deviceId = previewMatch[1];
    return displayController.getPreview(req, deviceId);
  }

  // GET /spotify/status - Whether a Spotify account is connected
  if (pathname === "/spotify/status" && method === "GET") {
    return spotifyController.getStatus();
  }

  // POST /pixelart/import-gif - Turn an uploaded GIF into Pixel Art widget config
  if (pathname === "/pixelart/import-gif" && method === "POST") {
    return pixelartController.importGifFile(req);
  }

  // POST /agents/events - Claude Code hooks report session state here
  if (pathname === "/agents/events" && method === "POST") {
    return agentsController.postEvent(req);
  }

  // GET /agents - Current Claude Code sessions
  if (pathname === "/agents" && method === "GET") {
    return agentsController.listAgents(req);
  }

  // GET /logs - Recent microcontroller serial output
  if (pathname === "/logs" && method === "GET") {
    return logsController.getLogs();
  }

  // GET /logs/stream - Live microcontroller serial output (Server-Sent Events)
  if (pathname === "/logs/stream" && method === "GET") {
    return logsController.streamLogs(req);
  }

  // GET /devices - List all devices
  if (pathname === "/devices" && method === "GET") {
    return widgetController.listDevices();
  }

  // GET /devices/:deviceId/widgets - List widgets for a device
  const widgetsListMatch = pathname.match(/^\/devices\/([^\/]+)\/widgets$/);
  if (widgetsListMatch && method === "GET") {
    const deviceId = widgetsListMatch[1];
    return widgetController.listWidgets(deviceId);
  }

  // POST /devices/:deviceId/widgets - Create a widget
  const widgetsCreateMatch = pathname.match(/^\/devices\/([^\/]+)\/widgets$/);
  if (widgetsCreateMatch && method === "POST") {
    const deviceId = widgetsCreateMatch[1];
    return widgetController.createWidget(req, deviceId);
  }

  // PUT /devices/:deviceId/widgets/reorder - Reorder widgets
  const widgetsReorderMatch = pathname.match(/^\/devices\/([^\/]+)\/widgets\/reorder$/);
  if (widgetsReorderMatch && method === "PUT") {
    const deviceId = widgetsReorderMatch[1];
    return widgetController.reorderWidgets(req, deviceId);
  }

  // PUT /widgets/:widgetId - Update a widget
  const widgetUpdateMatch = pathname.match(/^\/widgets\/(\d+)$/);
  if (widgetUpdateMatch && method === "PUT") {
    const widgetId = parseInt(widgetUpdateMatch[1]);
    return widgetController.updateWidget(req, widgetId);
  }

  // DELETE /widgets/:widgetId - Delete a widget
  const widgetDeleteMatch = pathname.match(/^\/widgets\/(\d+)$/);
  if (widgetDeleteMatch && method === "DELETE") {
    const widgetId = parseInt(widgetDeleteMatch[1]);
    return widgetController.deleteWidget(widgetId);
  }

  // Serve dashboard static files
  if (pathname.startsWith("/dashboard")) {
    const dashboardPath = pathname === "/dashboard" || pathname === "/dashboard/" 
      ? "/dashboard/index.html" 
      : pathname;
    
    const filePath = `${import.meta.dir}/../../dashboard/dist${dashboardPath.replace("/dashboard", "")}`;
    const file = Bun.file(filePath);
    
    if (await file.exists()) {
      return new Response(file);
    }
    
    // If file not found and it's a dashboard route, serve index.html (for client-side routing)
    if (pathname.startsWith("/dashboard/")) {
      const indexFile = Bun.file(`${import.meta.dir}/../../dashboard/dist/index.html`);
      if (await indexFile.exists()) {
        return new Response(indexFile);
      }
    }
  }

  return new Response("Not Found", { status: 404 });
};
