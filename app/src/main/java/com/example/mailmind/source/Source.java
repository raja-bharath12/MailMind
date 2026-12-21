package com.example.mailmind.source;

import java.util.List;

public interface Source {
    String getSourceType();

    String getSourceId();

    List<RawMessage> fetchRecent(long sinceMillis);
}
