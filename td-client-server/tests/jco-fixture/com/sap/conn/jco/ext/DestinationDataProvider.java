package com.sap.conn.jco.ext;
public interface DestinationDataProvider {
 java.util.Properties getDestinationProperties(String name);
 boolean supportsEvents();void setDestinationDataEventListener(Object listener);
}
