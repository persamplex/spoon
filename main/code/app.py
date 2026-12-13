from auth.credentials import Credentials
from auth.sessions import Sessions
from config import ADMIN_PASSWORD, ADDRESS, DATABASE_PATH, EXTENSION_ROOT, ICON_ROOT, WEB_ROOT
from database import Database
from connection import Connections
from extension_traces import ExtensionTraces
from config import DEVICE_WSS_URL
from devices import Devices
from playground import Playground
from openai_api import OpenAIAPI
from extension_package import ExtensionPackage
from routes import Routes
from server import WebServer
from tracing import Traces


def main():
    database = Database(DATABASE_PATH)
    database.initialize()
    extension = ExtensionPackage(EXTENSION_ROOT, ICON_ROOT)
    devices = Devices(database)
    connections = Connections(devices.verify_secret, ExtensionTraces(database), Playground(database))
    routes = Routes(extension, Credentials(ADMIN_PASSWORD), Sessions(database, ADMIN_PASSWORD), devices, DEVICE_WSS_URL)
    with WebServer(ADDRESS, WEB_ROOT, routes, connections, traces=Traces(database),
                   openai_api=OpenAIAPI(database, connections, devices)) as server:
        server.serve_forever()


if __name__ == "__main__":
    main()
